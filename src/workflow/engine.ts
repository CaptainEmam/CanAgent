/* DYNAMIC WORKFLOWS — the runtime half (the compiler lives in ./compile.ts,
 * the declarations in ./facade.ts, both mirroring the bundled-skill contract
 * in dynamic-workflows/SKILL.md).
 *
 * ARCHITECTURE (the journal is the spine):
 *  - A run is compiled once (typechecked against the facade), then executed
 *    inside a node:vm sandbox whose globals ARE the facade: agent(), world,
 *    files, git, channel, future, hole, phase, log, report, artifact.
 *  - EVERY facade call with a recordable outcome (asks, world.run, file/git
 *    reads) appends a JOURNAL entry to the run record. A re-execution — a
 *    fill splicing a hole body, a resume after restart, an amend importing a
 *    predecessor — replays that journal: matching calls return their recorded
 *    result instead of running again. That single mechanism gives fills,
 *    resumes and amends their "finished work settles from cache" semantics.
 *  - A subagent is a bounded mini-loop over the FULL tool set (injected —
 *    this module imports no tool registry, so there is no import cycle);
 *    ask<T> results are parsed as JSON against the schema text the compiler
 *    extracted from the script's own interfaces.
 *  - Holes park the run: the script's hole() call throws a HoleWait signal,
 *    the run persists as waiting-hole, and fill_workflow_hole splices the
 *    body INTO the run's script source (the effective script) and re-executes
 *    with the journal — the body sees every binding declared before the hole
 *    because it IS compiled where the hole stands.
 *
 * This module must NEVER import src/tools (cycle: tools → engine → tools).
 * The tool list arrives via configure(). */
"use strict";

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { compileWorkflow, readScriptFile, type CompiledWorkflow, type WorkflowDiagnostic } from "./compile";
import { FACADE_DTS, SNIPPET_EXTRA_DTS, SNIPPET_FORBIDDEN } from "./facade";
import { createProvider, type LLMProvider } from "../providers/factory";
import { classifyBashCommand } from "../tools/bashguard";
import { childEnv } from "../plugins/mcp";
import { endpointPort } from "../config";
import { hmacHex, verifyHmacHex } from "../util/installkey";
import type { Config } from "../config";
import type { Tool, ToolContext, WorkflowPermissionGate } from "../types";

/* ─────────────────────────── types ─────────────────────────── */

export type WorkflowStatus = "running" | "waiting-hole" | "waiting-question" | "completed" | "errored" | "stopped";

export interface JournalEntry {
  seq: number;
  kind: "ask" | "world" | "files" | "git" | "escalation";
  key: string;          // cache key (agent name + ordinal + prompt hash, etc.)
  result: unknown;      // JSON-serializable recorded outcome
}

export interface ArtifactRecord {
  id: string;
  kind: "markdown" | "file" | "chart" | "table" | "metrics" | "board";
  title?: string;
  description?: string;
  primary?: boolean;
  /** content artifacts: where the bytes live on disk */
  path?: string;
  /** presets: the declaration spec */
  spec?: Record<string, unknown>;
  /** presets: the items tagged to this id (after key-replacement) */
  data?: unknown[];
  /** content artifacts: inline markdown (UI renders it without a round-trip) */
  content?: string;
  /** file artifacts: the workspace-relative path the user opens */
  sourcePath?: string;
  version: number;
}

/** A subagent escalation: the run parks until the user (via answer_workflow_question) replies. */
export interface PendingQuestion {
  questionId: string;   // "question#<8 hex>" — the site id
  question: string;
}

export interface HoleWait {
  holeId: string;       // "hole#<8 hex>" — the site id
  name: string;
  prompt: string;
}

export interface WorkflowRun {
  id: string;
  name: string;
  status: WorkflowStatus;
  /** The EFFECTIVE script — what a resume replays and an amend revises. */
  scriptPath: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  resumedFrom?: string;
  journal: JournalEntry[];
  reports: unknown[];
  artifacts: ArtifactRecord[];
  phases: string[];
  currentPhase?: string;
  logs: string[];
  result?: unknown;
  error?: string;
  waitingHole?: HoleWait;
  pendingQuestion?: PendingQuestion;
  maxConcurrency?: number | null;
  /** per-run counters for journal keys */
  counters: Record<string, number>;
  cacheValid: boolean; // flips false after the first LIVE world.run / subagent write
  /** F8: HMAC-SHA256 over the record minus this field — verified before any
   *  journal replay (resume/amend/fill/answer). Never part of the payload. */
  _sig?: string;
}

export interface EngineOpts {
  tools: Tool[];
  getCfg: () => Config;
  getCwd: () => string;
  /** live SSE emitter (may be null between turns — the run record persists) */
  emit: (ev: unknown) => void;
  /** provider factory, swappable for tests */
  makeProvider?: (cfg: Config) => LLMProvider;
  /** storage root override (tests) */
  stateDir?: string;
  /** F1: permission gate for subagent tool calls — the host resolves
   *  needsPermission like the main loop (deny/ask/allow + classifier
   *  escalations). Absent → mutating tools are DENIED (default-deny). */
  permissionGate?: WorkflowPermissionGate;
}

/* ─────────────────────────── engine ─────────────────────────── */

/* ── F7 (production hardening 2026-11-12): VM REALM ISOLATION ───────────
 * The sandbox used to hand the script the raw host API — and EVERY host
 * object is an escape hatch: files.read.constructor IS the host Function,
 * so `files.read.constructor("return process")()` compiled and ran host
 * code (child_process, fs, process.env with the API key). Empirical finding
 * (2026-11-12): vm's codeGeneration:{strings:false} does NOT govern
 * HOST-realm constructors — it only blocks code generation for the context
 * itself. So the boundary is not a flag; it is REACHABILITY:
 *
 *   1. buildSandbox's raw API is stashed on __rawApi and never handed to
 *      the script. REALM_BOOTSTRAP (host-compiled, runs once per context)
 *      rebuilds the facade globals as CONTEXT-realm wrappers: data crosses
 *      as JSON (deep-copied in-context), host functions become in-context
 *      async wrappers, host throws cross as TAGGED context Errors
 *      ("__wf_signal:{...}" — a host Error instance handed to the script
 *      would itself be an escape: its .constructor is a host function).
 *      __rawApi is then deleted — no host object is reachable, ever.
 *   2. codeGeneration:{strings:false, wasm:false} makes every in-context
 *      code-generation path (eval, new Function, any reachable
 *      .constructor chain — Error.cls, JSON.parse.cls, ...) throw EvalError.
 *
 * Residual honesty: the isolation is same-process. Structural isolation
 * (a child-process runner with capability RPC) remains the endgame. */
const WF_SIGNAL_PREFIX = "__wf_signal:";
interface WfSignalTag { kind: "hole" | "ask" | "stop"; hole?: HoleWait; question?: PendingQuestion }
function parseWfSignal(e: unknown): WfSignalTag | null {
  // NB: a context-realm Error is NOT `instanceof Error` on the host side
  // (different prototype chain) and String() prefixes "Error: " — read
  // .message directly when it exists.
  const msg = typeof (e as { message?: unknown })?.message === "string"
    ? (e as { message: string }).message
    : String(e);
  if (msg.startsWith(WF_SIGNAL_PREFIX)) {
    try {
      const tag = JSON.parse(msg.slice(WF_SIGNAL_PREFIX.length)) as WfSignalTag;
      if (tag && (tag.kind === "hole" || tag.kind === "ask" || tag.kind === "stop")) return tag;
    } catch { /* malformed tag → fall through to instanceof */ }
  }
  // host-realm rejections (pre-bootstrap failures, direct host throws) keep
  // the original instanceof path
  if (e instanceof HoleSignal) return { kind: "hole", hole: e.hole };
  if (e instanceof AskUserSignal) return { kind: "ask", question: e.question };
  if (e instanceof StopSignal) return { kind: "stop" };
  return null;
}

const REALM_BOOTSTRAP = new vm.Script(`
"use strict";
const raw = globalThis.__rawApi;
delete globalThis.__rawApi;
const classify = raw.__classify;
// host throw -> context Error. Engine signals become TAGGED errors the host
// parses back on rejection; every other host error degrades to its message.
function errIn(e) {
  let tag = null;
  try { tag = classify(e); } catch (ignored) { tag = null; }
  if (tag) { const x = new Error("__wf_signal:" + JSON.stringify(tag)); x.name = "WfSignal"; return x; }
  return new Error(String((e && e.message) || e));
}
// host value -> context value. Only JSON data crosses; a host function
// reaching here is a boundary bug and is refused, not passed.
function out(v) {
  if (v === null || v === undefined) return v;
  const t = typeof v;
  if (t !== "object" && t !== "function") return v;
  if (typeof v.then === "function") return new Promise((res, rej) => { v.then((x) => res(out(x)), (e) => rej(errIn(e))); });
  if (t === "function") throw new Error("host function leaked across the sandbox boundary");
  return JSON.parse(JSON.stringify(v));
}
function fn(hostFn) {
  return async function (...args) {
    let r;
    try { r = hostFn(...args); } catch (e) { throw errIn(e); }
    return out(r);
  };
}
function objOf(hostObj, names) {
  const o = {};
  for (const k of names) o[k] = fn(hostObj[k].bind(hostObj));
  return o;
}
globalThis.args = JSON.parse(JSON.stringify(raw.args ?? {}));
globalThis.run = JSON.parse(JSON.stringify(raw.run ?? {}));
// pure context-side factory — never needed a host round-trip
globalThis.model = (id) => ({ __modelRef: String(id) });
if (raw.phase) globalThis.phase = fn(raw.phase);
if (raw.log) globalThis.log = fn(raw.log);
if (raw.report) globalThis.report = fn(raw.report);
if (raw.artifact) globalThis.artifact = objOf(raw.artifact, ["markdown", "file", "chart", "table", "metrics", "board"]);
if (raw.hole) globalThis.hole = fn(raw.hole);
if (raw.askUser) globalThis.askUser = fn(raw.askUser);
if (raw.files) globalThis.files = objOf(raw.files, ["glob", "read", "grep"]);
if (raw.git) globalThis.git = objOf(raw.git, Object.keys(raw.git));
if (raw.world) globalThis.world = objOf(raw.world, ["run"]);
globalThis.future = (body) => body();
if (raw.agent) {
  const handles = new Map();
  globalThis.agent = (name, persona) => {
    const h = raw.agent(name, persona);
    const key = String(name ?? "");
    if (handles.has(key)) return handles.get(key);
    const wrapped = { name: String(h.name ?? key), ask: fn((...a) => h.ask(...a)) };
    handles.set(key, wrapped);
    return wrapped;
  };
}
if (raw.channel) {
  globalThis.channel = (name) => {
    const ch = raw.channel(name);
    return {
      name: String(ch.name ?? ""),
      send: fn(ch.send.bind(ch)),
      close: fn(ch.close.bind(ch)),
      [Symbol.asyncIterator]() {
        const it = ch[Symbol.asyncIterator]();
        return {
          next: async () => {
            let r;
            try { r = await it.next(); } catch (e) { throw errIn(e); }
            return { value: out(r.value), done: r.done };
          },
        };
      },
    };
  };
}
`, { filename: "workflow-realm-bootstrap.js" });

const MAX_JOURNAL = 4096;
const MAX_REPORTS = 2048;

/** RECURSION SHIELD (final audit P1): run-lifecycle tools are invisible to
 *  workflow subagents — both from the schema list and at execution time.
 *  A subagent is already INSIDE a run; starting/amending/resuming another
 *  run from within one is unbounded fork-bomb recursion (create_workflow /
 *  amend_workflow / resume_workflow_run) or run-lifecycle blocking
 *  (wait_workflow can park a subagent for hours on a concurrency slot). */
export const WORKFLOW_LIFECYCLE_TOOLS = new Set([
  "create_workflow",
  "amend_workflow",
  "resume_workflow_run",
  "wait_workflow",
  "fill_workflow_hole",
  "answer_workflow_question",
  "get_workflow_run",
  "list_workflow_runs",
  "save_workflow",
  "list_saved_workflows",
  "eval_workflow_snippet",
]);
const MAX_LOGS = 600;
const REPORT_ITEM_CAP = 1_000_000;      // serialized bytes per item
const WORLD_OUTPUT_CAP = 16 * 1024 * 1024;
const FILE_READ_CAP = 1_000_000;
const GREP_MATCH_CAP = 2000;
const GREP_BYTES_CAP = 256 * 1024;
const ASK_SUMMARY_CAP = 24_000;

class HoleSignal extends Error {
  constructor(public hole: HoleWait) { super(`hole wait: ${hole.name}`); }
}
class AskUserSignal extends Error {
  constructor(public question: PendingQuestion) { super(`escalation: ${question.question}`); }
}
export class StopSignal extends Error {}

function hash8(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex").slice(0, 8);
}

class WorkflowEngine {
  tools: Tool[] = [];
  getCfg: () => Config = () => { throw new Error("workflow engine not configured"); };

  /** ENDPOINT-PORT SHIELD (live RCA 2026-11-12): ports the model endpoint
   *  itself listens on (parsed from baseURL) — bash calls from workflow
   *  subagents and world.run are refused if they would LISTEN on one. */
  private endpointPorts(): number[] {
    const p = endpointPort(this.getCfg().baseURL);
    return p === null ? [] : [p];
  }
  getCwd: () => string = () => process.cwd();
  emit: (ev: unknown) => void = () => {};
  makeProvider: (cfg: Config) => LLMProvider = (cfg) => createProvider(cfg);
  /** F1: subagent permission gate — null until a host wires one; while null,
   *  every needsPermission tool call from a subagent is DENIED. */
  permissionGate: WorkflowPermissionGate | null = null;
  stateDir = path.join(".canagent", "workflows");
  runs = new Map<string, WorkflowRun>();
  aborts = new Map<string, AbortController>();
  // stop flags for the graceful (journal-preserving) stop used by amend
  private stopping = new Set<string>();
  // live per-run liveness facts (channels + pending external work) for the deadlock watchdog
  private runtime = new Map<string, { channels: ChannelImpl<unknown>[]; pendingOps: () => number }>();

  configure(opts: Partial<EngineOpts>): void {
    if (opts.tools !== undefined) this.tools = opts.tools;
    if (opts.getCfg !== undefined) this.getCfg = opts.getCfg;
    if (opts.getCwd !== undefined) this.getCwd = opts.getCwd;
    if (opts.emit !== undefined) this.emit = opts.emit;
    if (opts.makeProvider !== undefined) this.makeProvider = opts.makeProvider;
    if (opts.stateDir !== undefined) this.stateDir = opts.stateDir;
    if (opts.permissionGate !== undefined) this.permissionGate = opts.permissionGate;
  }

  absState(sub: string): string {
    // path.resolve (not join): a test-injected absolute stateDir must win
    return path.resolve(this.getCwd(), this.stateDir, sub);
  }

  /* ── persistence ── */

  /** F8: HMAC over the record minus the signature field itself. Key order is
   *  stable (insertion order survives a save/load round-trip; `_sig` is
   *  always assigned last), so the canonical payload is reproducible. */
  private signRun(run: WorkflowRun): string {
    const { _sig, ...payload } = run;
    void _sig;
    return hmacHex(JSON.stringify(payload));
  }

  private persist(run: WorkflowRun): void {
    const dir = this.absState("runs");
    const target = path.join(dir, `${run.id}.json`);
    const tmp = path.join(dir, `.${run.id}.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString("hex")}.tmp`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      run.updatedAt = new Date().toISOString();
      run._sig = this.signRun(run);
      const body = JSON.stringify(run);
      fs.writeFileSync(tmp, body, "utf8");
      try {
        fs.renameSync(tmp, target);
      } catch {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
        fs.writeFileSync(target, body, "utf8");
      }
    } catch {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
      /* persistence must never kill a run */
    }
  }

  /** F8: integrity verdict for a loaded record. "tampered" refuses every
   *  journal-replay path; "unsigned" (pre-F8 legacy) replays NOTHING — the
   *  journal is cleared and the run re-executes fresh. */
  private integrity(run: WorkflowRun): "ok" | "unsigned" | "tampered" {
    const sig = run._sig;
    if (!sig) return "unsigned";
    const { _sig, ...payload } = run;
    void _sig;
    return verifyHmacHex(JSON.stringify(payload), sig) ? "ok" : "tampered";
  }

  /** F8: the replay gate shared by resume/amend/fill/answer. */
  private integrityGate(run: WorkflowRun, action: string): { ok: boolean; error?: string } {
    const verdict = this.integrity(run);
    if (verdict === "tampered") {
      return {
        ok: false,
        error:
          `${action}: run record failed the integrity check (signature mismatch) — it cannot be replayed. ` +
          `Start a new workflow (create_workflow) instead; the record is preserved for inspection.`,
      };
    }
    if (verdict === "unsigned") {
      run.journal = [];
      run.cacheValid = false;
      this.send(run, { wfEvent: "log", line: "[integrity] unsigned legacy run record — journal replay disabled, the run re-executes fresh" });
    }
    return { ok: true };
  }

  loadPersisted(): void {
    try {
      const dir = this.absState("runs");
      if (!fs.existsSync(dir)) return;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const run = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as WorkflowRun;
          if (run.status === "running" || run.status === "waiting-hole" || run.status === "waiting-question") run.status = "stopped"; // process died
          this.runs.set(run.id, run);
        } catch { /* skip corrupt */ }
      }
    } catch { /* ignore */ }
  }

  getRun(id: string): WorkflowRun | undefined {
    return this.runs.get(id);
  }

  /* ── eventing ── */
  private send(run: WorkflowRun, ev: Record<string, unknown>): void {
    try { this.emit({ type: "wf", wfId: run.id, wfName: run.name, wfStatus: run.status, ...ev }); } catch { /* ignore */ }
  }

  /* ── creation ── */
  async create(opts: {
    name: string;
    script?: string;
    path?: string;
    savedName?: string;
    args?: Record<string, unknown>;
    maxConcurrency?: number | null;
  }): Promise<{ ok: true; runId: string } | { ok: false; diagnostics: WorkflowDiagnostic[]; draftPath?: string }> {
    let source: string;
    if (typeof opts.script === "string") source = opts.script;
    else if (typeof opts.path === "string") source = readScriptFile(this.resolveWorkspace(opts.path));
    else if (opts.savedName) {
      const saved = this.loadSaved(opts.savedName);
      if (!saved) throw new Error(`saved workflow "${opts.savedName}" not found (list_saved_workflows to check)`);
      source = saved.source;
      if (opts.args === undefined && saved.args) {
        opts.args = Object.fromEntries(Object.entries(saved.args).map(([k, d]) => [k, d.default]));
      }
    } else throw new Error("one of script | path | savedName is required");

    const id = `dwf-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const draftDir = this.absState("drafts");
    fs.mkdirSync(draftDir, { recursive: true });
    const draftPath = path.join(draftDir, `${id}.ts`);
    const compiled = compileWorkflow(source, { facadeDts: FACADE_DTS, virtualName: `${opts.name || id}.ts` });
    fs.writeFileSync(draftPath, source, "utf8");
    if (!compiled.js) return { ok: false, diagnostics: compiled.diagnostics, draftPath };

    const run: WorkflowRun = {
      id, name: opts.name || opts.savedName || id, status: "running",
      scriptPath: draftPath, source, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      journal: [], reports: [], artifacts: [], phases: [], logs: [],
      counters: {}, cacheValid: false, maxConcurrency: opts.maxConcurrency ?? null,
    };
    this.runs.set(id, run);
    this.persist(run);
    this.send(run, { wfEvent: "started", phases: [] });
    void this.execute(run, compiled, opts.args ?? {}, undefined);
    return { ok: true, runId: id };
  }

  /* ── execution ── */
  private async execute(run: WorkflowRun, compiled: CompiledWorkflow, wfArgs: Record<string, unknown>, cacheFrom?: WorkflowRun): Promise<void> {
    const abort = new AbortController();
    this.aborts.set(run.id, abort);
    run.status = "running";
    run.waitingHole = undefined;
    if (cacheFrom) {
      // import the predecessor's finished work as the replay cache
      run.journal = cacheFrom.journal.map((e) => ({ ...e }));
      run.cacheValid = true;
    } else if (!run.journal.length) {
      run.cacheValid = false;
    }
    this.persist(run);
    // F8: WALL-CLOCK DEADLINE — the vm timeout covers only the synchronous
    // prelude and the watchdog only channel deadlocks; an async stage that
    // never settles burned model spend forever. On expiry the run stops
    // through the SAME path as a user stop (abort → signal-aware ops settle).
    const timeoutCfg = Number(this.getCfg().workflowRunTimeoutMs);
    const deadlineMs = Number.isFinite(timeoutCfg) && timeoutCfg > 0 ? Math.max(1_000, timeoutCfg) : 1_800_000;
    const deadlineTimer = setTimeout(() => {
      const line = `[deadline] run exceeded ${Math.round(deadlineMs / 60_000)} min — stopping (workflowRunTimeoutMs)`;
      run.logs.push(line); // the record must carry the reason, not just the live SSE event
      if (run.logs.length > MAX_LOGS) run.logs.splice(0, run.logs.length - MAX_LOGS);
      this.send(run, { wfEvent: "log", line });
      void this.stop(run.id);
      // HARD FAILSAFE: a script parked on a promise NOTHING can reject (a
      // bare `await new Promise(() => {})`) never observes the abort — after
      // a grace window, finalize the record and drop the tracking; a zombie
      // vm promise is ignored via the aborts-token guard below.
      setTimeout(() => this.forceFinalize(run, abort), 15_000);
    }, deadlineMs);
    try {
      const sandbox = this.buildSandbox(run, compiled, wfArgs, cacheFrom, abort.signal);
      this.watchdogStart(run, abort);
      // F7: realm isolation — see the block comment at WF_SIGNAL_PREFIX.
      const context = vm.createContext({ __rawApi: sandbox }, {
        name: `workflow:${run.id}`,
        codeGeneration: { strings: false, wasm: false },
      });
      REALM_BOOTSTRAP.runInContext(context, { timeout: 5_000 });
      const main = new vm.Script(compiled.js as string, { filename: run.scriptPath });
      const promise = main.runInContext(context, { timeout: 60_000 }) as Promise<unknown>;
      const result = await promise;
      if (this.aborts.get(run.id) !== abort) return; // deadline-finalized while this vm promise was still parked
      run.status = "completed";
      run.result = this.jsonSafe(result, "return value");
      this.send(run, { wfEvent: "done", result: run.result, artifacts: run.artifacts });
    } catch (e) {
      if (this.aborts.get(run.id) !== abort) return; // deadline-finalized — never overwrite the forced outcome
      const signal = parseWfSignal(e);
      if (signal?.kind === "hole" && signal.hole) {
        run.status = "waiting-hole";
        run.waitingHole = signal.hole;
        this.send(run, { wfEvent: "hole", hole: run.waitingHole, phases: run.phases });
      } else if (signal?.kind === "ask" && signal.question) {
        run.status = "waiting-question";
        run.pendingQuestion = signal.question;
        this.send(run, { wfEvent: "question", question: run.pendingQuestion, phases: run.phases });
      } else if (signal?.kind === "stop") {
        run.status = "stopped";
        this.send(run, { wfEvent: "done", stopped: true });
      } else {
        run.status = "errored";
        run.error = String((e as Error)?.message ?? e).slice(0, 2000);
        this.send(run, { wfEvent: "done", errored: true, error: run.error });
      }
    } finally {
      clearTimeout(deadlineTimer);
      // OWNERSHIP GUARD (F8, race found live): when a stop lands while the vm
      // promise is still draining across the realm boundary, a resume can
      // start execute#2 BEFORE execute#1's finally runs — the stale finally
      // then deleted execute#2's aborts entry (and killed its watchdog), so
      // execute#2's completion token-guard bailed and the run froze at
      // "running" forever. Only the OWNING execution cleans up; a superseded
      // finally is a no-op (the map entry was already replaced by #2's).
      if (this.aborts.get(run.id) === abort) {
        this.aborts.delete(run.id);
        this.watchdogStop(run.id);
        this.markSettled(run);
        this.persist(run);
      }
    }
  }

  /* ── background notifications ──
   * A run that settles while NOBODY is observing it (the turn stopped
   * waiting, the agent was busy elsewhere) must not be lost: the server
   * injects drainSettledNotifications() at the next turn start. wait_workflow
   * / get_workflow_run mark a run seen the moment they surface its outcome. */
  private settledUnreported = new Set<string>();
  private markSettled(run: WorkflowRun): void {
    if (run.status === "completed" || run.status === "errored" || run.status === "waiting-hole" || run.status === "waiting-question") {
      this.settledUnreported.add(run.id);
    }
  }
  /** Mark a run's outcome as seen by the agent (wait/get surfaced it). */
  markReported(runId: string): void {
    this.settledUnreported.delete(runId);
  }
  /** Return — and clear — every run that settled with no observer. */
  drainSettledNotifications(): Array<{ id: string; name: string; status: WorkflowStatus; note: string }> {
    const out: Array<{ id: string; name: string; status: WorkflowStatus; note: string }> = [];
    for (const id of [...this.settledUnreported]) {
      const r = this.runs.get(id);
      if (!r) { this.settledUnreported.delete(id); continue; }
      let note: string;
      if (r.status === "completed") note = "completed — result: " + JSON.stringify(r.result ?? null).slice(0, 300);
      else if (r.status === "errored") note = "errored — " + String(r.error ?? "").slice(0, 300);
      else if (r.status === "waiting-hole") note = `waiting at hole "${r.waitingHole?.name}" (hole_id ${r.waitingHole?.holeId}) — write the body and call fill_workflow_hole`;
      else note = `escalated a question: "${String(r.pendingQuestion?.question ?? "").slice(0, 200)}" (question_id ${r.pendingQuestion?.questionId}) — relay it to the user and call answer_workflow_question`;
      out.push({ id, name: r.name, status: r.status, note });
    }
    this.settledUnreported.clear();
    return out;
  }

  /* ── deadlock watchdog ──
   * A channel reader parked on next() hangs forever when NO producer can ever
   * send/close again. The engine tracks (a) open channels' waiter counts and
   * (b) a counter of pending external work (ask / world.run / git / artifact
   * publish — anything whose completion does NOT depend on a channel). If a
   * waiter exists while that counter is 0, the awaiting branch can never
   * resume: every concurrent stage has settled or is itself channel-blocked,
   * and nothing else will close the channel. Two consecutive ticks guard
   * against microtask timing; the waiters are then rejected with a
   * diagnosable error instead of hanging until a manual stop. */
  private static WATCHDOG_INTERVAL_MS = 1_000;
  private static WATCHDOG_STRIKES = 2;
  private watchdogs = new Map<string, ReturnType<typeof setInterval>>();
  private watchdogStart(run: WorkflowRun, abort: AbortController): void {
    // a superseded execution's interval is OVERWRITTEN in the map, never
    // stopped (its finally is ownership-guarded) — clear it here or it ticks
    // forever and pins the process
    const stale = this.watchdogs.get(run.id);
    if (stale) { clearInterval(stale); this.watchdogs.delete(run.id); }
    const rt = this.runtime.get(run.id);
    if (!rt) return;
    let strikes = 0;
    const wd = setInterval(() => {
      if (this.stopping.has(run.id) || abort.signal.aborted) { strikes = 0; return; }
      const waiterChannels = rt.channels.filter((c) => c.waiterCount > 0);
      if (waiterChannels.length && rt.pendingOps() === 0) {
        if (++strikes < WorkflowEngine.WATCHDOG_STRIKES) return;
        this.watchdogStop(run.id);
        const names = [...new Set(waiterChannels.map((c) => `"${c.name}"`))].join(", ");
        const err = new Error(
          `DeadlockDetected — nobody can send on or close ${names}: every concurrent stage has settled or is itself ` +
          `waiting on a channel. A send()/close() must run concurrently (inside future(async () => …)) while the ` +
          `channel is consumed, and every producer path must end with close().`,
        );
        this.send(run, { wfEvent: "log", line: `[watchdog] ${err.message}`, phase: run.currentPhase });
        for (const c of waiterChannels) c.failAll(err);
      } else strikes = 0;
    }, WorkflowEngine.WATCHDOG_INTERVAL_MS);
    this.watchdogs.set(run.id, wd);
  }
  private watchdogStop(id: string): void {
    const wd = this.watchdogs.get(id);
    if (wd) { clearInterval(wd); this.watchdogs.delete(id); }
    this.runtime.delete(id);
  }

  /** F8 — deadline failsafe: finalize a run whose vm promise can never
   *  settle (a bare `await new Promise(() => {})` observes no abort and no
   *  watchdog deadlock). Force-stops the record and drops ALL tracking —
   *  the watchdog interval of a parked run would otherwise tick forever —
   *  while the aborts-token guard in execute() keeps the zombie promise
   *  from ever overwriting this outcome if it settles later. */
  private forceFinalize(run: WorkflowRun, abort: AbortController): void {
    if (this.aborts.get(run.id) !== abort) return; // already settled
    if (!abort.signal.aborted) abort.abort();
    run.status = "stopped";
    run.waitingHole = undefined;
    run.pendingQuestion = undefined;
    this.send(run, { wfEvent: "done", stopped: true });
    this.aborts.delete(run.id);
    this.watchdogStop(run.id);
    this.markSettled(run);
    this.persist(run);
  }

  /* ── sandbox construction ── */
  private buildSandbox(
    run: WorkflowRun,
    compiled: CompiledWorkflow,
    wfArgs: Record<string, unknown>,
    cacheFrom: WorkflowRun | undefined,
    signal: AbortSignal,
  ): Record<string, unknown> {
    const send = (ev: Record<string, unknown>): void => this.send(run, ev);
    const interfaces = compiled.interfaces;
    const presets = new Map<string, ArtifactRecord>();
    let primarySet = run.artifacts.some((a) => a.primary);
    let liveWrite = false; // first live workspace mutation invalidates the cache

    const pushJournal = (entry: Omit<JournalEntry, "seq">): JournalEntry => {
      const e: JournalEntry = { ...entry, seq: run.journal.length };
      run.journal.push(e);
      if (run.journal.length > MAX_JOURNAL) run.journal.splice(0, run.journal.length - MAX_JOURNAL);
      this.persist(run);
      return e;
    };

    /** Replay lookup: a cache entry with the SAME key recorded in a previous
     *  run (amend/fill/resume) settles from cache while cacheValid holds. */
    const cacheLookup = (key: string): unknown | undefined => {
      if (!run.cacheValid || !cacheFrom) return undefined;
      const hit = run.journal.find((e) => e.key === key);
      return hit ? hit.result : undefined;
    };

    /* ── phase / log / report ── */
    const phase = (name: string): void => {
      if (!run.phases.includes(name)) { run.phases.push(name); send({ wfEvent: "phase", name, phases: run.phases }); }
      run.currentPhase = name;
      this.persist(run);
    };
    const log = (message: string): void => {
      const line = String(message);
      run.logs.push(line);
      if (run.logs.length > MAX_LOGS) run.logs.splice(0, run.logs.length - MAX_LOGS);
      send({ wfEvent: "log", line, phase: run.currentPhase });
    };
    const report = (item: unknown, artifactId?: string): void => {
      const safe = this.jsonSafe(item, "report item");
      const bytes = JSON.stringify(safe) ?? "null";
      if (bytes.length > REPORT_ITEM_CAP) throw new Error(`report item exceeds the 1 MiB cap (${bytes.length} bytes)`);
      if (run.reports.length >= MAX_REPORTS) throw new Error("report cap reached for this run");
      run.reports.push(safe);
      if (artifactId !== undefined) {
        const preset = presets.get(String(artifactId));
        if (!preset) throw new Error(`report tag "${artifactId}" names no declared artifact`);
        preset.data = this.applyPresetItem(preset, safe);
      }
      send({ wfEvent: "report", item: safe, artifactId, phase: run.currentPhase });
    };

    /* ── artifacts ── */
    const artifact = {
      markdown: async (id: string, content: string, opts?: Record<string, unknown>): Promise<ArtifactRef> =>
        track(this.publishContent(run, presets, id, "markdown", content, opts, () => this.persist(run), () => (primarySet = true))),
      file: async (id: string, wsPath: string, opts?: Record<string, unknown>): Promise<ArtifactRef> =>
        track(this.publishContent(run, presets, id, "file", wsPath, opts, () => this.persist(run), () => (primarySet = true), () => { liveWrite = false; })),
      chart: (id: string, spec: Record<string, unknown>): void => this.declarePreset(run, presets, "chart", id, spec),
      table: (id: string, spec: Record<string, unknown>): void => this.declarePreset(run, presets, "table", id, spec),
      metrics: (id: string, spec: Record<string, unknown>): void => this.declarePreset(run, presets, "metrics", id, spec),
      board: (id: string, spec: Record<string, unknown>): void => this.declarePreset(run, presets, "board", id, spec),
    };

    /* ── channels + futures ──
     * The watchdog needs live liveness facts: every open channel is registered,
     * and pendingOps counts external work that settles WITHOUT any channel
     * (ask, world.run, git, artifact publish). A future body awaiting one of
     * those keeps the counter > 0; a body awaiting a CHANNEL does not — which
     * is exactly the state that turns fatal when nothing can close it. */
    const openChannels: ChannelImpl<unknown>[] = [];
    let pendingOps = 0;
    const track = <T,>(p: Promise<T>): Promise<T> => {
      pendingOps++;
      return p.finally(() => { pendingOps--; });
    };
    const channel = <T,>(name?: string): ChannelImpl<T> => {
      const ch = new ChannelImpl<T>(name ?? "channel");
      openChannels.push(ch as unknown as ChannelImpl<unknown>);
      return ch;
    };
    const future = <T,>(body: () => Promise<T>): Promise<T> => body();
    this.runtime.set(run.id, { channels: openChannels, pendingOps: () => pendingOps });

    /* ── world.run ── */
    const worldRun = async (cmd: string, argv?: string[], opts?: { timeoutMs?: number; output?: "full" | "discard" | { tail: number } }): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
      if (typeof cmd !== "string" || !cmd.trim()) throw new Error("world.run: the command must be a non-empty string");
      if (cmd.includes("\n")) throw new Error("world.run: one command per call, fixed argv — no newlines/shells");
      const args = (argv ?? []).map((a) => String(a));
      const key = `world:${cmd}§${hash8(JSON.stringify(args))}`;
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as { exitCode: number; stdout: string; stderr: string };
      const res = await track(this.execWorld(cmd, args, opts ?? {}, this.getCwd(), signal));
      if (res.aborted || signal.aborted || this.stopping.has(run.id)) throw new StopSignal("run stopped");
      liveWrite = true;
      run.cacheValid = false;
      pushJournal({ kind: "world", key, result: res });
      return res;
    };

    /* ── files / git (recorded reads) ── */
    const filesGlob = async (pattern: string): Promise<string[]> => {
      const key = `files:glob:${pattern}`;
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as string[];
      const out = await this.globWorkspace(pattern, this.getCwd());
      pushJournal({ kind: "files", key, result: out });
      return out;
    };
    const filesRead = async (p: string): Promise<string> => {
      const abs = this.resolveWorkspace(p);
      const st = fs.statSync(abs);
      if (!st.isFile()) throw new Error(`files.read: "${p}" is not a file`);
      if (st.size > FILE_READ_CAP) throw new Error(`files.read: "${p}" is ${st.size} bytes — over the 1 MB cap`);
      const key = `files:read:${p}:${st.size}`;
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as string;
      const text = fs.readFileSync(abs, "utf8");
      pushJournal({ kind: "files", key, result: text });
      return text;
    };
    const filesGrep = async (pattern: string, glob?: string): Promise<Array<{ path: string; line: number; text: string }>> => {
      const key = `files:grep:${pattern}§${glob ?? ""}`;
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as Array<{ path: string; line: number; text: string }>;
      const out = await this.grepWorkspace(pattern, glob, this.getCwd());
      pushJournal({ kind: "files", key, result: out });
      return out;
    };
    const gitExec = async (gitArgs: string[], cap: number): Promise<string> => {
      const res = await track(this.execWorld("git", gitArgs, { timeoutMs: 30_000 }, this.getCwd(), signal));
      if (res.exitCode !== 0) throw new Error(`git ${gitArgs[0]} failed: ${res.stderr.slice(0, 400)}`);
      const out = res.stdout;
      if (out.length > cap) throw new Error(`git ${gitArgs[0]} output ${out.length} bytes — over the ${cap} cap; narrow the call`);
      return out;
    };
    const gitChanged = async (base?: string): Promise<string[]> => {
      const key = `git:changed:${base ?? "HEAD"}`;
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as string[];
      let out: string[];
      if (base) {
        const diff = await gitExec(["diff", "--name-only", base], 1_000_000);
        out = [...new Set(diff.split("\n").map((l) => l.trim()).filter(Boolean))];
      } else {
        const tracked = await gitExec(["diff", "--name-only", "HEAD"], 1_000_000).catch(() => "");
        const st = await gitExec(["status", "--porcelain"], 1_000_000).catch(() => "");
        const untracked = st.split("\n").filter((l) => l.startsWith("??")).map((l) => l.slice(3).trim());
        out = [...new Set([...tracked.split("\n").map((l) => l.trim()).filter(Boolean), ...untracked])];
      }
      pushJournal({ kind: "git", key, result: out });
      return out;
    };
    const gitDiff = async (base?: string, p?: string): Promise<string> => {
      const key = `git:diff:${base ?? "HEAD"}§${p ?? ""}`;
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as string;
      const gitArgs = p ? ["diff", base ?? "HEAD", "--", p] : ["diff", base ?? "HEAD"];
      const out = await gitExec(gitArgs, 512 * 1024);
      pushJournal({ kind: "git", key, result: out });
      return out;
    };
    const gitStatus = async (): Promise<Record<string, unknown>> => {
      const key = "git:status";
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as Record<string, unknown>;
      const st = await gitExec(["status", "--porcelain", "--branch"], 1_000_000);
      let branch: string | undefined;
      const staged: string[] = [], unstaged: string[] = [], untracked: string[] = [];
      for (const line of st.split("\n")) {
        if (line.startsWith("## ")) { const m = /## ([^.\s]+)/.exec(line); branch = m?.[1]; continue; }
        if (!line.trim()) continue;
        const x = line[0], y = line[1], f = line.slice(3).trim();
        if (x === "?") untracked.push(f);
        else { if (x !== " ") staged.push(f); if (y !== " ") unstaged.push(f); }
      }
      const out = { branch, clean: staged.length + unstaged.length + untracked.length === 0, staged, unstaged, untracked };
      pushJournal({ kind: "git", key, result: out });
      return out;
    };
    const gitLog = async (count?: number): Promise<Array<Record<string, string>>> => {
      const n = Math.max(1, Math.min(100, Math.floor(Number(count) || 20)));
      const key = `git:log:${n}`;
      const cached = cacheLookup(key);
      if (cached !== undefined) return cached as Array<Record<string, string>>;
      const out = await gitExec(["log", `-${n}`, "--pretty=format:%H%x09%s%x09%an%x09%aI"], 1_000_000);
      const commits = out.split("\n").filter(Boolean).map((l) => {
        const [hash, subject, author, date] = l.split("\t");
        return { hash, subject, author, date };
      });
      pushJournal({ kind: "git", key, result: commits });
      return commits;
    };

    /* ── subagents ── */
    const sema = this.makeSemaphore(Math.max(1, Math.min(64, run.maxConcurrency ?? 4)));
    const agentHandles = new Map<string, AgentHandle>();
    const agent = (name?: string, persona?: string | Record<string, unknown>): AgentHandle => {
      // Same name within ONE execution = the same subagent ("to share one,
      // share the returned value"). The JOURNAL is cache, not live state —
      // a replayed run recreates every named handle (live RCA: the duplicate
      // check scanned the imported journal and killed every replay).
      if (typeof name === "string" && name && agentHandles.has(name)) return agentHandles.get(name) as AgentHandle;
      const handle = new AgentHandle(name ?? "", typeof persona === "string" ? { system: persona } : (persona ?? {}));
      if (typeof name === "string" && name) agentHandles.set(name, handle);
      return handle;
    };

    const self = this;
    class AgentHandle {
      private seq = 0;
      private queue: Promise<void> = Promise.resolve(); // FIFO asks per subagent
      constructor(public readonly name: string, public readonly persona: { system?: string; model?: unknown }) {}
      ask<T = unknown>(instructions: string, schemaName?: string): Promise<T> {
        const askOrdinal = ++this.seq;
        const doAsk = () => sema.run(async () => {
          const prompt = this.buildPrompt(instructions, schemaName, interfaces);
          run.counters.anon = (run.counters.anon ?? 0) + 1;
          const key = this.name
            ? `ask:${this.name}#${askOrdinal}:${hash8(prompt)}`
            : `ask:anon#${run.counters.anon}:${hash8(prompt)}`;
          const cached = cacheLookup(key);
          if (cached !== undefined) return cached;
          const out = await track(self.runSubagent(run, this, prompt, signal, () => { liveWrite = true; run.cacheValid = false; }, schemaName !== undefined));
          pushJournal({ kind: "ask", key, result: out });
          return out;
        });
        // FIFO: asks on one subagent serialize in call order
        const result = this.queue.then(doAsk, doAsk);
        this.queue = result.then(() => undefined, () => undefined);
        return result as Promise<T>;
      }
      private buildPrompt(instructions: string, schemaName: string | undefined, ifaceMap: Record<string, string>): string {
        if (!schemaName) return instructions;
        const schema = ifaceMap[schemaName];
        if (!schema) return instructions;
        return (
          `${instructions}\n\n` +
          `ANSWER FORMAT: end your reply with ONE fenced \`\`\`json block whose content is exactly a JSON object ` +
          `matching this interface (no extra keys, no commentary inside the block):\n${schema}`
        );
      }
    }

    /* ── holes ── */
    const holeNames = new Set<string>();
    const hole = async (name: string, promptOrBody?: unknown, body?: unknown): Promise<unknown> => {
      const isBody2 = typeof promptOrBody === "function";
      if (typeof name !== "string" || !name.trim() || name.length > 128) throw new Error("hole: name must be a non-empty string of at most 128 characters");
      if (holeNames.has(name)) throw new Error(`hole name "${name}" is used twice — a hole is a phase and two holes with one name would be one`);
      holeNames.add(name);
      if (isBody2 && typeof promptOrBody === "function") return (promptOrBody as () => Promise<unknown>)();
      const prompt = typeof promptOrBody === "string" ? promptOrBody : "";
      if (typeof body === "function") {
        // filled form reached at runtime (the fill body was spliced into source)
        return (body as () => Promise<unknown>)();
      }
      // UNFILLED: park the branch — the run persists as waiting-hole
      throw new HoleSignal({ holeId: `hole#${hash8(`${run.id}:${name}`)}`, name, prompt });
    };

    /* ── escalation (askUser) ──
     * Park the run as waiting-question. answer_workflow_question records the
     * reply in the journal and replays: every earlier step settles from cache,
     * the askUser SITE returns the recorded answer, and the run continues. */
    let escSeq = 0;
    const askUser = async (question: string): Promise<string> => {
      if (typeof question !== "string" || !question.trim()) throw new Error("askUser: the question must be a non-empty string");
      const seq = ++escSeq;
      const key = `escalation:${seq}:${hash8(question)}`;
      const answered = cacheLookup(key);
      if (answered !== undefined) return answered as string;
      throw new AskUserSignal({ questionId: `question#${hash8(`${run.id}:${seq}:${question}`)}`, question });
    };

    /* ── the RAW sandbox API ──
     * F7: this object NEVER reaches the script — REALM_BOOTSTRAP exposes
     * context-realm wrappers and drops the reference. The old `__wf`
     * (interfaces/send/pushJournal/cacheLookup) had zero consumers anywhere
     * in src/, tests or the skill docs — dead surface handed to every
     * script for free; removed. */
    return {
      args: Object.freeze({ ...wfArgs }),
      run: Object.freeze({ id: run.id, ...(run.resumedFrom ? { resumedFrom: run.resumedFrom } : {}) }),
      phase, log, report, artifact,
      agent, hole, channel, askUser,
      files: { glob: filesGlob, read: filesRead, grep: filesGrep },
      git: { changedFiles: gitChanged, diff: gitDiff, status: gitStatus, log: gitLog },
      world: { run: worldRun },
      // F7: the bootstrap's errIn asks this to convert engine signals into
      // tagged context-realm errors (see WF_SIGNAL_PREFIX block comment).
      __classify: (e: unknown): Record<string, unknown> | null => {
        if (e instanceof HoleSignal) return { kind: "hole", hole: (e as HoleSignal).hole };
        if (e instanceof AskUserSignal) return { kind: "ask", question: (e as AskUserSignal).question };
        if (e instanceof StopSignal) return { kind: "stop" };
        return null;
      },
      // sandbox plumbing (CommonJS wrapper the compiler emitted)
      require: undefined, module: undefined, exports: undefined,
    };
  }

  /* ── subagent execution (the full-tool mini-loop) ── */
  private async runSubagent(
    run: WorkflowRun,
    handle: { name: string; persona: { system?: string; model?: unknown } },
    prompt: string,
    signal: AbortSignal,
    onLiveWrite: () => void,
    typed = false,
  ): Promise<unknown> {
    const cfg = this.getCfg();
    const cfgForAgent: Config = handle.persona.model
      ? { ...cfg, model: String((handle.persona.model as { __modelRef?: string }).__modelRef ?? handle.persona.model) }
      : cfg;
    const provider = this.makeProvider(cfgForAgent);
    const native = cfgForAgent.nativeTools !== false;
    const { extractToolCalls } = await import("../agent/toolparse");
    const system =
      (handle.persona.system ? handle.persona.system + "\n\n" : "") +
      "You are a subagent inside a workflow run of CanAgent, a local coding agent. You have the FULL tool set " +
      "(read/list/glob/grep/walk/write/edit/bash and more). Do the task with real tool calls, cite paths as path:line, " +
      "never claim a check you did not run, and say plainly what you could not do. Finish with your final answer and " +
      "STOP calling tools. " +
      "Mutating tools (bash/write/edit) ride the user's permission gates: a call answered with " +
      "ERROR: permission denied was NOT executed — continue without it or take a different approach, and never re-issue it verbatim. " +
      "If the task is impossible to complete as specified, say exactly what blocks it instead of improvising around it.";
    const cwd = this.getCwd();
    const messages: Array<{ role: "system" | "user" | "assistant" | "tool"; content: string; tool_call_id?: string; toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }> }> = [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ];
    /* F1 (production hardening 2026-11-11): the OLD ctx here carried
     * `approve: async () => true` and execCall NEVER consulted
     * spec.needsPermission — one workflow-script approval silently became
     * blanket consent for every bash/write/edit its subagents issued, even
     * under permissions.bash = "ask". A subagent now rides the SAME gates as
     * the main loop: the host-injected permissionGate resolves deny/ask/allow
     * (ask = the SAME approval UI), and absent a gate, mutating tools are
     * DENIED — never silently executed. The context is built per call so
     * classifier escalations (bashguard ask-verdicts, AGENTS.md memory guard)
     * can carry the offending call to the same gate instead of dying
     * silently in the no-channel path. */
    const execCall = async (name: string, args: Record<string, unknown>): Promise<string> => {
      // RECURSION SHIELD (final audit P1): the engine runs with the FULL TOOLS
      // array, which includes the workflow lifecycle tools. A subagent that
      // calls create_workflow/amend_workflow/resume_workflow_run spawns a NEW
      // run whose subagents can spawn more runs — unbounded fork-bomb
      // recursion under permissions.workflow="allow". Subagents are INSIDE a
      // run: they never get run-lifecycle tools, in the schema list below AND
      // here at execution time (a hallucinated call cannot slip through).
      if (WORKFLOW_LIFECYCLE_TOOLS.has(name)) {
        return `ERROR: "${name}" is a run-lifecycle tool and is not available to workflow subagents (a subagent is already INSIDE a workflow run). Continue your assigned stage with the regular tools.`;
      }
      const tool = this.tools.find((t) => t.spec.name === name);
      if (!tool) return `ERROR: unknown tool "${name}"`;
      const permKey = tool.spec.needsPermission;
      if (permKey) {
        const approved = this.permissionGate
          ? await this.permissionGate({ permKey, toolName: name, args })
          : false; // no gate wired → default-deny, never silent execution
        if (!approved) {
          return (
            `ERROR: permission denied. "${name}" requires "${permKey}" permission and was not approved ` +
            `(workflow subagents ride the same permission gates as the main loop). ` +
            `Continue without this call — use a read-only tool, propose the change in your answer, or take a different approach.`
          );
        }
      }
      const ctx: ToolContext = {
        cwd,
        approve: async () => true, // per-call gate handled above (main-loop parity)
        // ENDPOINT-PORT SHIELD (RCA 2026-11-12): workflow subagents inherit
        // the same endpoint-port protection as the main loop's bash tool.
        protectedPorts: this.endpointPorts(),
        signal,
        status: (m) => this.send(run, { wfEvent: "log", line: `[${handle.name || "subagent"}] ${m}` }),
        requestApproval: this.permissionGate
          ? (reason) => this.permissionGate!({ permKey: permKey ?? "bash", toolName: name, args, reason })
          : undefined, // no gate → escalations stay denied (types.ts contract)
      };
      try {
        const r = await tool.run(args, ctx);
        if (name === "write" || name === "edit" || name === "bash") onLiveWrite();
        return (r.output || "(empty result)").slice(0, ASK_SUMMARY_CAP);
      } catch (err) {
        return `ERROR: ${err instanceof Error ? err.message : String(err)}`.slice(0, ASK_SUMMARY_CAP);
      }
    };
    const schemas = this.tools
      .filter((t) => !WORKFLOW_LIFECYCLE_TOOLS.has(t.spec.name))
      .map((t) => ({
      type: "function",
      function: {
        name: t.spec.name,
        description: t.spec.description,
        parameters: t.spec.jsonSchema ?? {
          type: "object",
          properties: Object.fromEntries(Object.entries(t.spec.parameters).map(([k, d]) => [k, { type: "string", description: d }])),
          required: Object.keys(t.spec.parameters),
        },
      },
    }));

    let finalText = "";
    for (let round = 0; round < 24; round++) {
      if (this.stopping.has(run.id)) throw new StopSignal("run stopped");
      if (signal.aborted) throw new StopSignal("run stopped");
      let content = "";
      let calls: Array<{ name: string; args: Record<string, unknown>; id?: string }> = [];
      if (native) {
        const choice = await provider.chatTools(messages, schemas, signal);
        content = (choice?.content ?? "").trim();
        calls = (choice?.toolCalls ?? []).map((c) => ({ name: c.name, args: c.args, id: c.id }));
      } else {
        const choice = await provider.chatAuto(messages, () => {}, signal);
        content = (choice?.content ?? "").trim();
        calls = extractToolCalls(content);
      }
      finalText = content;
      if (!calls.length) break;
      if (native) {
        messages.push({ role: "assistant", content, toolCalls: calls.map((c) => ({ id: c.id ?? `w${round}-${c.name}`, name: c.name, args: c.args })) });
        for (const c of calls) {
          const out = await execCall(c.name, c.args);
          messages.push({ role: "tool", content: out, tool_call_id: c.id ?? `w${round}-${c.name}` });
        }
      } else {
        const results = [];
        for (const c of calls) {
          const out = await execCall(c.name, c.args);
          results.push(`<mresult tool="${c.name}">\n${out}\n</mresult>`);
        }
        messages.push({ role: "assistant", content });
        messages.push({ role: "user", content: results.join("\n\n") });
      }
    }
    if (!finalText.trim()) throw new Error(`subagent "${handle.name || "anon"}" returned an empty answer after 24 rounds`);

    // UNTYPED ask (no interface type argument): the facade contract — the answer
    // IS the final reply text. JSON extraction below is for typed asks only.
    if (!typed) return finalText;

    // typed results: the LAST fenced ```json block of the final reply, or the
    // whole reply when it is itself JSON. One repair round on parse failure.
    const extracted = this.extractJson(finalText);
    if (extracted.ok) return extracted.value;
    // one repair round: feed the parse failure back
    const repairPrompt =
      `${prompt}\n\nYour previous reply ended with a JSON block that could NOT be parsed: ${extracted.error}. ` +
      `Reply again — same task, but END with one valid fenced \`\`\`json block matching the requested interface and nothing after it.`;
    const choice = native
      ? await (async () => {
          messages.push({ role: "user", content: repairPrompt });
          return provider.chatTools(messages, schemas, signal);
        })()
      : await (async () => {
          messages.push({ role: "user", content: repairPrompt });
          return provider.chatAuto(messages, () => {}, signal);
        })();
    const second = (choice?.content ?? "").trim() || finalText;
    const secondParse = this.extractJson(second);
    if (secondParse.ok) return secondParse.value;
    throw new Error(`subagent "${handle.name || "anon"}" answer failed schema JSON parsing twice: ${secondParse.error}`);
  }

  private extractJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
    const t = text.trim();
    // 1) the last fenced json block
    const fences = [...t.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)];
    for (let i = fences.length - 1; i >= 0; i--) {
      const body = fences[i][1].trim();
      try { return { ok: true, value: JSON.parse(body) }; } catch { /* try earlier fences */ }
    }
    // 2) the whole reply as JSON
    try { return { ok: true, value: JSON.parse(t) }; } catch { /* continue */ }
    // 3) the outermost {...} span
    const start = t.indexOf("{");
    const end = t.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try { return { ok: true, value: JSON.parse(t.slice(start, end + 1)) }; } catch { /* fall through */ }
    }
    return { ok: false, error: "no parsable JSON object found" };
  }

  /* ── artifacts ── */
  private declarePreset(run: WorkflowRun, presets: Map<string, ArtifactRecord>, kind: ArtifactRecord["kind"], id: string, spec: Record<string, unknown>): void {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id)) throw new Error(`artifact id "${id}" must be 1-64 characters of [A-Za-z0-9_.-]`);
    const existing = presets.get(id);
    const record: ArtifactRecord = existing ?? { id, kind, version: 1 };
    if (existing && existing.kind !== kind) throw new Error(`artifact id "${id}" was declared as ${existing.kind}; one id belongs to one kind`);
    record.spec = spec;
    record.title = typeof spec.title === "string" ? spec.title : undefined;
    record.description = typeof spec.description === "string" ? spec.description : undefined;
    if (spec.primary === true && !run.artifacts.some((a) => a.primary && a.id !== id)) record.primary = true;
    if (typeof spec.title === "string" && spec.title.length > 120) throw new Error("artifact title over 120 characters");
    if (typeof spec.description === "string" && spec.description.length > 500) throw new Error("artifact description over 500 characters");
    presets.set(id, record);
    const idx = run.artifacts.findIndex((a) => a.id === id);
    const persisted: ArtifactRecord = { ...record, data: record.data ?? [] };
    if (idx >= 0) run.artifacts[idx] = persisted; else run.artifacts.push(persisted);
    this.persist(run);
    this.send(run, { wfEvent: "artifact", artifact: persisted });
  }

  private applyPresetItem(preset: ArtifactRecord, item: unknown): unknown[] {
    const data = Array.isArray(preset.data) ? [...preset.data] : [];
    const keyField = (preset.spec as { key?: string })?.key as string | undefined;
    if (keyField && item && typeof item === "object") {
      const kv = (item as Record<string, unknown>)[keyField];
      const idx = data.findIndex((d) => d && typeof d === "object" && (d as Record<string, unknown>)[keyField] === kv);
      if (idx >= 0) data[idx] = item; else data.push(item);
    } else data.push(item);
    return data;
  }

  private async publishContent(
    run: WorkflowRun,
    presets: Map<string, ArtifactRecord>,
    id: string,
    kind: "markdown" | "file",
    contentOrPath: string,
    opts: Record<string, unknown> | undefined,
    persist: () => void,
    markPrimary: () => void,
    _unused?: () => void,
  ): Promise<{ id: string; version: number }> {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id)) throw new Error(`artifact id "${id}" must be 1-64 characters of [A-Za-z0-9_.-]`);
    const prev = run.artifacts.filter((a) => a.id === id);
    const version = (prev[prev.length - 1]?.version ?? 0) + 1;
    const title = typeof opts?.title === "string" ? opts.title : id;
    if (title.length > 120) throw new Error("artifact title over 120 characters");
    const description = typeof opts?.description === "string" ? opts.description : undefined;
    if (description && description.length > 500) throw new Error("artifact description over 500 characters");

    let bytes: Buffer;
    let ext: string;
    if (kind === "markdown") {
      if (contentOrPath.length > 256 * 1024) throw new Error("markdown artifact over the 256 KB cap");
      bytes = Buffer.from(contentOrPath, "utf8");
      ext = "md";
    } else {
      const abs = this.resolveWorkspace(contentOrPath);
      const st = fs.statSync(abs);
      if (!st.isFile()) throw new Error(`artifact file "${contentOrPath}" is not a file`);
      if (st.size > 20 * 1024 * 1024) throw new Error(`artifact file over the 20 MiB cap`);
      bytes = fs.readFileSync(abs);
      ext = path.extname(abs).replace(/^\./, "") || "bin";
    }
    const dir = this.absState(path.join("artifacts", run.id));
    fs.mkdirSync(dir, { recursive: true });
    const outPath = path.join(dir, `${id}.v${version}.${ext}`);
    fs.writeFileSync(outPath, bytes);

    const primary = opts?.primary === true;
    if (primary && run.artifacts.some((a) => a.primary && a.id !== id)) throw new Error("primary artifact already set for this run (one per run)");
    if (primary) markPrimary();
    const record: ArtifactRecord = {
      id, kind, title, description, primary, path: outPath, version,
      ...(kind === "markdown" ? { content: contentOrPath } : { sourcePath: contentOrPath }),
    };
    const idx = run.artifacts.findIndex((a) => a.id === id && a.kind === kind);
    if (idx >= 0) run.artifacts[idx] = record; else run.artifacts.push(record);
    persist();
    this.send(run, { wfEvent: "artifact", artifact: record });
    return { id, version };
  }

  /* ── world / workspace primitives ── */
  resolveWorkspace(p: string): string {
    if (typeof p !== "string" || !p.trim()) throw new Error("path cannot be empty");
    const root = path.resolve(this.getCwd());
    const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(root, p);
    const rel = path.relative(root, abs);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) return abs;
    // Also permit paths inside the engine's own state directory (e.g. draftPath when stateDir is in os.tmpdir)
    const stateRoot = this.absState("");
    const stateRel = path.relative(stateRoot, abs);
    if (!stateRel.startsWith("..") && !path.isAbsolute(stateRel)) return abs;
    throw new Error(`path "${p}" is outside the workspace`);
  }

  private async execWorld(cmd: string, args: string[], opts: { timeoutMs?: number; output?: "full" | "discard" | { tail: number } }, cwd: string, signal: AbortSignal): Promise<{ exitCode: number; aborted?: boolean; stdout: string; stderr: string }> {
    // ENDPOINT-PORT SHIELD (RCA 2026-11-12): workflow world.run is shielded
    // exactly like the bash tool — binding the model endpoint's port
    // hijacks the LLM traffic for the whole host.
    const verdict = classifyBashCommand(`${cmd} ${args.join(" ")}`.trim(), cwd, {
      protectedPorts: this.endpointPorts(),
    });
    if (verdict.verdict === "deny" || verdict.verdict === "ask") {
      throw new Error(`world.run blocked (${verdict.verdict}): ${verdict.reason}`);
    }
    const timeoutMs = Math.max(1000, Math.floor(opts.timeoutMs ?? 300_000));
    const outMode = opts.output ?? "full";
    return new Promise((resolve, reject) => {
      let child: ReturnType<typeof spawn>;
      try {
        const nodeBinDir = path.dirname(process.execPath);
        const curPath = process.env.PATH || process.env.Path || "";
        const spawnPath = curPath.includes(nodeBinDir) ? curPath : `${nodeBinDir}${path.delimiter}${curPath}`;
        // final-audit 4 P2: F10 parity — the MCP layer refuses wholesale env
        // inheritance (AGENT_API_KEY / CANAGENT_SERVER_TOKEN / cloud creds of
        // every dev tool used to flow into children); a workflow world.run
        // child gets the same OS-runtime allowlist, with PATH patched for the
        // vendored node. Workflow start is permission-gated, but gating is a
        // decision, not a secret boundary.
        const allowEnv = childEnv(undefined);
        child = spawn(cmd, args, { cwd, windowsHide: true, env: { ...allowEnv, PATH: spawnPath, Path: spawnPath } });
      } catch (e) {
        reject(new Error(`world.run: failed to spawn "${cmd}" — ${(e as Error).message}`));
        return;
      }
      const killTree = () => {
        try {
          if (process.platform === "win32" && child.pid) {
            spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" }).unref();
          } else {
            child.kill("SIGKILL");
          }
        } catch { /* ignore */ }
      };
      let stdout = "", stderr = "";
      const cap = outMode === "discard" ? 0 : WORLD_OUTPUT_CAP;
      const capStd = (cur: string, more: string): string => {
        const total = cur + more;
        if (outMode === "discard") return "";
        if (total.length <= cap) return total;
        if (outMode && typeof outMode === "object" && "tail" in outMode) {
          const keep = Math.max(0, Math.floor(outMode.tail));
          return (cur + more).slice(-keep);
        }
        reject(new Error(`world.run: "${cmd}" output exceeded the 16 MiB cap — pass opts.output "discard" or { tail: n }`));
        killTree();
        return total;
      };
      child.stdout?.on("data", (d: Buffer) => { stdout = capStd(stdout, d.toString("utf8")); });
      child.stderr?.on("data", (d: Buffer) => { stderr = capStd(stderr, d.toString("utf8")); });
      const timer = setTimeout(() => {
        killTree();
        reject(new Error(`world.run: "${cmd}" timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        killTree();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (e: Error) => { clearTimeout(timer); reject(new Error(`world.run: failed to spawn "${cmd}" — ${e.message}`)); });
      child.on("exit", (code) => {
        clearTimeout(timer);
        if (signal.aborted) {
          resolve({ exitCode: null as unknown as number, aborted: true, stdout, stderr });
          return;
        }
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });
    });
  }

  private async globWorkspace(pattern: string, cwd: string): Promise<string[]> {
    // zero-dependency glob: ** / * / ? segments, files only, sorted, capped
    if (typeof pattern !== "string" || !pattern.trim()) throw new Error("files.glob: pattern cannot be empty");
    const re = this.globToRegex(pattern);
    const out: string[] = [];
    const root = path.resolve(cwd);
    const walkDir = (dir: string, rel: string, budget: { n: number }): void => {
      if (budget.n <= 0 || out.length > 2000) return;
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (budget.n <= 0) return;
        budget.n--;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (e.name === "node_modules" || e.name === ".git" || e.name === ".canagent" || e.name === ".sessions") continue;
          walkDir(path.join(dir, e.name), r, budget);
        } else if (e.isFile()) {
          if (re.test(r)) { out.push(r); if (out.length > 2000) throw new Error("files.glob: over 2000 files — narrow the pattern"); }
        }
      }
    };
    try { walkDir(root, "", { n: 60_000 }); } catch (e) { if ((e as Error).message.startsWith("files.glob:")) throw e; }
    return out.sort();
  }

  private globToRegex(pattern: string): RegExp {
    let rx = "";
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      if (ch === "*") {
        if (pattern[i + 1] === "*") {
          rx += "(?:.*)";
          if (pattern[i + 2] === "/") i += 2; else i += 1;
        } else rx += "[^/]*";
      } else if (ch === "?") rx += "[^/]";
      else rx += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`^${rx}$`);
  }

  private async grepWorkspace(pattern: string, glob: string | undefined, cwd: string): Promise<Array<{ path: string; line: number; text: string }>> {
    let re: RegExp;
    try { re = new RegExp(pattern); } catch (e) { throw new Error(`files.grep: invalid pattern — ${(e as Error).message}`); }
    const files = await this.globWorkspace(glob ?? "**/*", cwd);
    const out: Array<{ path: string; line: number; text: string }> = [];
    let bytes = 0;
    for (const f of files) {
      if (out.length >= GREP_MATCH_CAP) throw new Error(`files.grep: over ${GREP_MATCH_CAP} matches — narrow the pattern or glob`);
      let text: string;
      try {
        const st = fs.statSync(path.join(cwd, f));
        if (st.size > FILE_READ_CAP) continue;
        text = fs.readFileSync(path.join(cwd, f), "utf8");
      } catch { continue; }
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          out.push({ path: f, line: i + 1, text: lines[i].slice(0, 400) });
          bytes += Math.min(400, lines[i].length);
          if (out.length >= GREP_MATCH_CAP) throw new Error(`files.grep: over ${GREP_MATCH_CAP} matches — narrow the pattern or glob`);
          if (bytes >= GREP_BYTES_CAP) throw new Error("files.grep: over 256 KB of results — narrow the pattern or glob");
        }
      }
    }
    return out;
  }

  /* ── misc ── */
  private makeSemaphore(n: number): { run<T>(f: () => Promise<T>): Promise<T> } {
    let active = 0;
    const waiters: Array<() => void> = [];
    const release = (): void => {
      active--;
      const w = waiters.shift();
      if (w) w();
    };
    return {
      run<T>(f: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
          const start = (): void => {
            active++;
            f().then(resolve, reject).finally(release);
          };
          if (active < n) start();
          else waiters.push(start);
        });
      },
    };
  }

  private jsonSafe(v: unknown, what: string): unknown {
    const seen = new WeakSet<object>();
    const walk = (x: unknown, depth: number): unknown => {
      if (depth > 12) return "[deep]";
      if (x === null || typeof x === "string" || typeof x === "number" || typeof x === "boolean") return x;
      if (typeof x === "function" || typeof x === "symbol" || typeof x === "bigint" || x instanceof Date || x instanceof Promise) {
        return `[unserializable ${typeof x}]`;
      }
      if (Array.isArray(x)) return x.map((i) => walk(i, depth + 1));
      if (typeof x === "object") {
        if (seen.has(x as object)) return "[circular]";
        seen.add(x as object);
        const out: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(x as Record<string, unknown>)) out[k] = walk(val, depth + 1);
        return out;
      }
      return String(x);
    };
    return walk(v, 0);
  }

  /* ── public operations ── */

  /** ResolveWorkflowQuestion: record the user's reply and replay the run.
   *  The replay settles every earlier step from the journal and the askUser
   *  site returns the recorded answer — the answer is INPUT, not a live write,
   *  so the cache stays valid. */
  async answerQuestion(runId: string, questionId: string, answer: string): Promise<{ ok: boolean; error?: string }> {
    const run = this.runs.get(runId);
    if (!run) return { ok: false, error: "run not found" };
    if (run.status !== "waiting-question" || !run.pendingQuestion) return { ok: false, error: "question_not_waiting — the run is not waiting for an answer" };
    if (run.pendingQuestion.questionId !== questionId) {
      return { ok: false, error: `question_not_waiting — waiting at ${run.pendingQuestion.questionId}, not ${questionId}` };
    }
    const q = run.pendingQuestion;
    if (typeof answer !== "string" || answer.length > 100_000) return { ok: false, error: "answer must be a string of at most 100,000 characters" };
    const gate = this.integrityGate(run, "answer_workflow_question");
    if (!gate.ok) return { ok: false, error: gate.error };
    // rebuild the deterministic escalation key: ordinals replay identically,
    // and the hash matches only if the SAME question re-parks — guard anyway
    const findEscalationKey = (): string | undefined => {
      for (let i = 1; i <= run.journal.length + 8; i++) {
        const k = `escalation:${i}:${hash8(q.question)}`;
        if (!run.journal.some((e) => e.key === k)) return k;
      }
      return undefined;
    };
    const key = findEscalationKey();
    if (!key) return { ok: false, error: "could not compute the escalation journal key" };
    run.pendingQuestion = undefined;
    run.journal.push({ seq: run.journal.length, kind: "escalation", key, result: answer });
    this.persist(run);
    this.send(run, { wfEvent: "answered", questionId, phases: run.phases });
    let compiled;
    try {
      compiled = compileWorkflow(run.source, { facadeDts: FACADE_DTS, virtualName: `${run.name}.ts` });
    } catch (e) {
      return { ok: false, error: `replay compile failed: ${(e as Error).message}` };
    }
    if (!compiled.js) return { ok: false, error: "replay compile failed", };
    await this.execute(run, compiled, {}, this.cacheSource(run));
    return { ok: true };
  }

  /** FillWorkflowHole: splice the body into the run's script source and replay. */
  async fillHole(runId: string, holeId: string, bodySource: string): Promise<{ ok: boolean; diagnostics?: WorkflowDiagnostic[]; error?: string; draftPath?: string; phasesAdded?: string[] }> {
    const run = this.runs.get(runId);
    if (!run) return { ok: false, error: "run not found" };
    if (run.status !== "waiting-hole" || !run.waitingHole) return { ok: false, error: "hole_not_waiting — the run is not waiting at that hole" };
    if (run.waitingHole.holeId !== holeId) return { ok: false, error: `hole_not_waiting — waiting at ${run.waitingHole.holeId} (${run.waitingHole.name}), not ${holeId}` };
    const gate = this.integrityGate(run, "fill_workflow_hole");
    if (!gate.ok) return { ok: false, error: gate.error };
    const name = run.waitingHole.name;

    // splice: hole("Name", …last-arg) gains `, async () => { …body… }` before
    // its closing paren. Find the hole call by name, paren-match from its
    // opening "(" — string/comment aware enough for authored scripts.
    const source = run.source;
    const idx = this.findHoleCall(source, name);
    if (idx < 0) return { ok: false, error: `hole call "${name}" not found in the run's script — amend instead` };
    const [openParen, closeParen] = this.matchParens(source, idx);
    if (openParen < 0 || closeParen < 0) return { ok: false, error: `could not match the parens of hole "${name}"` };
    const spliced =
      source.slice(0, closeParen) +
      `, async () => {\n${bodySource}\n}` +
      source.slice(closeParen);

    const compiled = compileWorkflow(spliced, { facadeDts: FACADE_DTS, virtualName: `${run.name}.ts` });
    if (!compiled.js) return { ok: false, diagnostics: compiled.diagnostics };

    const phasesBefore = new Set(run.phases);
    run.source = spliced;
    fs.writeFileSync(run.scriptPath, spliced, "utf8");
    run.waitingHole = undefined;
    const holeFill = { kind: "hole", key: `hole:${holeId}`, result: "filled" } as unknown as JournalEntry;
    run.journal.push(holeFill); // marker: the fill happened (amend cache keeps it)
    this.persist(run);
    this.send(run, { wfEvent: "filled", hole: { holeId, name } });
    await this.execute(run, compiled, {}, this.cacheSource(run));
    const phasesAdded = run.phases.filter((p) => !phasesBefore.has(p));
    return { ok: true, draftPath: run.scriptPath, phasesAdded };
  }

  /** Locate the hole call for `name` (hole("Name"… / hole<T>("Name"…). */
  private findHoleCall(source: string, name: string): number {
    const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const n = esc(name);
    const re = new RegExp("hole(?:<[^>]*>)?\\(\\s*(?:\"" + n + "\"|'" + n + "'|`" + n + ")");
    const m = re.exec(source);
    if (m) return m.index;
    return -1;
  }

  /** Match the parens of the call whose "(" sits at or after `from`. */
  /** Match the parens of the call whose "(" sits at or after `from`.
   *  String-aware INCLUDING template-literal interpolations (`${ … }` may
   *  contain the closing paren of a nested call — live RCA: the hole prompt
   *  `survey: ${JSON.stringify(survey)}` ended the scan early). Modes stack:
   *  code → ('…' | "…" | `…`) → code-per-interpolation, with brace counting
   *  inside interpolations so nested braces never pop the template. */
  private matchParens(source: string, from: number): [number, number] {
    const open = source.indexOf("(", from);
    if (open < 0) return [-1, -1];
    type Mode = { kind: "code"; paren: number; brace: number } | { kind: "tmpl" } | { kind: "str"; q: string };
    const stack: Mode[] = [{ kind: "code", paren: 0, brace: 0 }];
    let esc = false;
    for (let i = open; i < source.length; i++) {
      const ch = source[i];
      const top = stack[stack.length - 1];
      if (esc) { esc = false; continue; }
      if (top.kind === "str") {
        if (ch === "\\") { esc = true; continue; }
        if (ch === top.q) stack.pop();
        continue;
      }
      if (top.kind === "tmpl") {
        if (ch === "\\") { esc = true; continue; }
        if (ch === "`") { stack.pop(); continue; }
        if (ch === "$" && source[i + 1] === "{") { i++; stack.push({ kind: "code", paren: 0, brace: 0 }); continue; }
        continue;
      }
      // code mode
      if (ch === '"' || ch === "'" || ch === "`") { stack.push(ch === "`" ? { kind: "tmpl" } : { kind: "str", q: ch }); continue; }
      if (ch === "(") top.paren++;
      else if (ch === ")") {
        top.paren--;
        if (top.paren === 0 && stack.length === 1) return [open, i];
      } else if (ch === "{") top.brace++;
      else if (ch === "}") {
        if (top.brace > 0) top.brace--;
        else {
          // closes a template interpolation: pop the code frame
          stack.pop();
          const t2 = stack[stack.length - 1];
          if (t2 && t2.kind !== "tmpl") return [open, -1]; // malformed — bail
        }
      }
    }
    return [open, -1];
  }

  /** The run to import journal cache from: the run itself when re-executing
   *  after a fill (its own journal), else nothing. */
  private cacheSource(run: WorkflowRun): WorkflowRun {
    return run;
  }

  async stop(runId: string): Promise<boolean> {
    const run = this.runs.get(runId);
    if (!run) return false;
    if (run.status === "running" || run.status === "waiting-hole" || run.status === "waiting-question") {
      this.stopping.add(runId);
      this.aborts.get(runId)?.abort();
      run.status = "stopped";
      run.waitingHole = undefined;
      run.pendingQuestion = undefined;
      this.persist(run);
      this.send(run, { wfEvent: "done", stopped: true });
      this.stopping.delete(runId);
    }
    return true;
  }

  /** Graceful stop for amend (the "agent resume mid-request" guarantee):
   *  give the IN-FLIGHT ask / world.run a bounded window to finish and journal
   *  itself, so the amended run replays it from cache instead of re-paying it.
   *  Two consecutive quiet ticks (no tracked op pending) mean the script is
   *  between steps or parked — safe to stop immediately. Falls back to a hard
   *  stop when the window lapses. */
  private async drainStop(runId: string, timeoutMs = 120_000): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== "running") return;
    const t0 = Date.now();
    let quiet = 0;
    while (Date.now() - t0 < timeoutMs) {
      const rt = this.runtime.get(runId);
      if (!rt) break; // execute() already settled and cleaned up
      if (rt.pendingOps() === 0) {
        if (++quiet >= 2) break;
      } else quiet = 0;
      await new Promise((r) => setTimeout(r, 250));
    }
    await this.stop(runId);
  }

  async resume(runId: string): Promise<{ ok: boolean; error?: string }> {
    const run = this.runs.get(runId);
    if (!run) return { ok: false, error: "run not found" };
    if (run.status === "running") return { ok: false, error: "run is already running" };
    const gate = this.integrityGate(run, "resume_workflow_run");
    if (!gate.ok) return { ok: false, error: gate.error };
    const compiled = compileWorkflow(run.source, { facadeDts: FACADE_DTS, virtualName: `${run.name}.ts` });
    if (!compiled.js) return { ok: false, error: "the run's script no longer compiles: " + (compiled.diagnostics[0]?.message ?? "?") };
    run.status = "running";
    this.persist(run);
    await this.execute(run, compiled, {}, this.cacheSource(run));
    return { ok: true };
  }

  async amend(runId: string, opts: { script?: string; path?: string; name?: string; maxConcurrency?: number | null }): Promise<{ ok: boolean; error?: string; diagnostics?: WorkflowDiagnostic[]; newRunId?: string; draftPath?: string }> {
    const prev = this.runs.get(runId);
    if (!prev) return { ok: false, error: "run not found" };
    const gate = this.integrityGate(prev, "amend_workflow");
    if (!gate.ok) return { ok: false, error: gate.error };
    let source: string;
    if (typeof opts.script === "string") source = opts.script;
    else if (typeof opts.path === "string") source = readScriptFile(this.resolveWorkspace(opts.path));
    else source = prev.source;

    const draftDir = this.absState("drafts");
    fs.mkdirSync(draftDir, { recursive: true });
    const newId = `dwf-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const draftPath = path.join(draftDir, `${newId}.ts`);
    const compiled = compileWorkflow(source, { facadeDts: FACADE_DTS, virtualName: `${opts.name ?? prev.name}.ts` });
    fs.writeFileSync(draftPath, source, "utf8");
    if (!compiled.js) return { ok: false, diagnostics: compiled.diagnostics, draftPath };

    if (prev.status === "running") await this.drainStop(prev.id);
    else if (prev.status === "waiting-hole" || prev.status === "waiting-question") await this.stop(prev.id);
    prev.status = "stopped";
    this.persist(prev);

    const run: WorkflowRun = {
      id: newId,
      name: opts.name ?? prev.name,
      status: "running",
      scriptPath: draftPath,
      source,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      resumedFrom: prev.id,
      journal: prev.journal.map((e) => ({ ...e })), // import finished work as the cache
      reports: [],
      artifacts: prev.artifacts.map((a) => ({ ...a })), // keep the user's artifacts
      phases: [], logs: [], counters: {}, cacheValid: true,
      maxConcurrency: opts.maxConcurrency ?? prev.maxConcurrency ?? null,
    };
    this.runs.set(newId, run);
    this.persist(run);
    this.send(run, { wfEvent: "started", resumedFrom: prev.id });
    void this.execute(run, compiled, {}, prev);
    return { ok: true, newRunId: newId, draftPath };
  }

  /* ── saved workflows ── */
  saveSaved(opts: { name: string; description: string; whenToUse?: string; scope: "project" | "global"; source: string; args?: Record<string, unknown> }): { ok: boolean; error?: string; path?: string } {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(opts.name)) return { ok: false, error: "name must be 1-64 characters of letters, digits, dot, dash, underscore" };
    const dir = opts.scope === "global"
      ? path.join(process.env.USERPROFILE || process.env.HOME || ".", ".canagent", "workflows", "saved")
      : this.absState("saved");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${opts.name}.dwf.ts`);
    const header =
      `/* zcode-workflow\n` +
      JSON.stringify({ name: opts.name, description: opts.description, whenToUse: opts.whenToUse ?? "", args: opts.args ?? {} }, null, 2) +
      `\n*/\n`;
    fs.writeFileSync(file, header + opts.source, "utf8");
    return { ok: true, path: file };
  }

  loadSaved(name: string): { source: string; args?: Record<string, Record<string, unknown>> } | undefined {
    for (const dir of [this.absState("saved"), path.join(process.env.USERPROFILE || process.env.HOME || ".", ".canagent", "workflows", "saved")]) {
      const file = path.join(dir, `${name}.dwf.ts`);
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, "utf8");
        const m = /^\/\* zcode-workflow\n([\s\S]*?)\n\*\/\n?/.exec(raw);
        let args: Record<string, Record<string, unknown>> | undefined;
        let source = raw;
        if (m) {
          try { args = (JSON.parse(m[1]) as { args?: Record<string, Record<string, unknown>> }).args; } catch { /* no args */ }
          source = raw.slice(m[0].length);
        }
        return { source, args };
      }
    }
    return undefined;
  }

  listSaved(): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const dir of [this.absState("saved"), path.join(process.env.USERPROFILE || process.env.HOME || ".", ".canagent", "workflows", "saved")]) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith(".dwf.ts")) continue;
        try {
          const raw = fs.readFileSync(path.join(dir, f), "utf8");
          const m = /^\/\* zcode-workflow\n([\s\S]*?)\n\*\/\n?/.exec(raw);
          const meta = m ? (JSON.parse(m[1]) as Record<string, unknown>) : {};
          out.push({ name: path.basename(f, ".dwf.ts"), ...meta, path: path.join(dir, f) });
        } catch { /* skip */ }
      }
    }
    return out;
  }

  /** EvalWorkflowSnippet: compile + run synchronously; nothing persists.
   *  The FULL facade is typechecked, but agent()/report()/artifact()/hole()/
   *  phase()/model() get dedicated "not available in a snippet" diagnostics
   *  (compile.ts forbid list) — the eval bench has the world-reading half. */
  async evalSnippet(code: string, timeoutMs = 60_000): Promise<{ ok: boolean; result?: unknown; logs?: string[]; error?: string; diagnostics?: WorkflowDiagnostic[] }> {
    const compiled = compileWorkflow(code, { facadeDts: FACADE_DTS, virtualName: "snippet.ts", forbid: SNIPPET_FORBIDDEN });
    if (!compiled.js) return { ok: false, diagnostics: compiled.diagnostics };
    const logs: string[] = [];
    const sandbox: Record<string, unknown> = {
      args: Object.freeze({}),
      run: Object.freeze({ id: `dwfeval-${hash8(code)}` }),
      log: (m: string) => logs.push(String(m)),
      files: {
        glob: (p: string) => this.globWorkspace(p, this.getCwd()),
        read: (p: string) => { const a = this.resolveWorkspace(p); return fsp.readFile(a, "utf8"); },
        grep: (p: string, g?: string) => this.grepWorkspace(p, g, this.getCwd()),
      },
      git: {
        changedFiles: async (base?: string) => {
          const res = await this.execWorld("git", base ? ["diff", "--name-only", base] : ["diff", "--name-only", "HEAD"], {}, this.getCwd(), new AbortController().signal);
          if (res.exitCode !== 0) throw new Error(res.stderr.slice(0, 300));
          return res.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
        },
      },
      world: { run: (cmd: string, args?: string[], opts?: { timeoutMs?: number }) => this.execWorld(cmd, (args ?? []).map(String), opts ?? {}, this.getCwd(), new AbortController().signal) },
      channel: <T,>(n?: string) => new ChannelImpl<T>(n ?? "channel"),
      __classify: (e: unknown): Record<string, unknown> | null => (e instanceof StopSignal ? { kind: "stop" } : null),
      require: undefined, module: undefined, exports: undefined,
    };
    // F7: same realm isolation as real runs — see WF_SIGNAL_PREFIX block.
    const context = vm.createContext({ __rawApi: sandbox }, {
      name: "workflow-snippet",
      codeGeneration: { strings: false, wasm: false },
    });
    REALM_BOOTSTRAP.runInContext(context, { timeout: 5_000 });
    const script = new vm.Script(compiled.js, { filename: "snippet.ts" });
    const result = await Promise.race([
      script.runInContext(context, { timeout: 60_000 }) as Promise<unknown>,
      new Promise((_, rej) => setTimeout(() => rej(new Error(`snippet timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)),
    ]);
    return { ok: true, result: this.jsonSafe(result, "snippet result"), logs };
  }

  /** Public snapshot for tools/UI. */
  snapshot(id: string): Record<string, unknown> | undefined {
    const r = this.runs.get(id);
    if (!r) return undefined;
    return {
      id: r.id, name: r.name, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
      resumedFrom: r.resumedFrom, scriptPath: r.scriptPath,
      phases: r.phases, currentPhase: r.currentPhase, logs: r.logs.slice(-50),
      journalSize: r.journal.length, reports: r.reports.length,
      artifacts: r.artifacts, result: r.result, error: r.error, waitingHole: r.waitingHole,
      pendingQuestion: r.pendingQuestion,
    };
  }

  /** All runs, newest first (list_workflow_runs + the UI runs center). */
  listRuns(): Array<{ id: string; name: string; status: WorkflowStatus; createdAt: string; updatedAt: string; currentPhase?: string; resumedFrom?: string }> {
    return [...this.runs.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({
        id: r.id, name: r.name, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
        ...(r.currentPhase ? { currentPhase: r.currentPhase } : {}),
        ...(r.resumedFrom ? { resumedFrom: r.resumedFrom } : {}),
      }));
  }
}

/* ── channel implementation (unbounded FIFO, async-iterable) ── */
class ChannelImpl<T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private waiters: Array<{ resolve: (r: IteratorResult<T>) => void; reject: (e: Error) => void }> = [];
  private closed = false;
  constructor(public readonly name: string) {}
  send(item: T): void {
    if (this.closed) throw new Error(`ChannelClosed — channel "${this.name}" is closed`);
    const w = this.waiters.shift();
    if (w) w.resolve({ value: item, done: false });
    else this.queue.push(item);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiters.splice(0)) w.resolve({ value: undefined as unknown as T, done: true });
  }
  /** Readers currently parked on next() (the watchdog's deadlock signal). */
  get waiterCount(): number { return this.waiters.length; }
  /** Watchdog: reject every parked reader — the run dies with the reason instead of hanging. */
  failAll(err: Error): void {
    for (const w of this.waiters.splice(0)) w.reject(err);
    this.closed = true;
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.queue.length) return Promise.resolve({ value: this.queue.shift() as T, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as unknown as T, done: true });
        return new Promise<IteratorResult<T>>((resolve, reject) => this.waiters.push({ resolve, reject }));
      },
    };
  }
}

interface ArtifactRef { id: string; version: number }

export const workflowEngine = new WorkflowEngine();
