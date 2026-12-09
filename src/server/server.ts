/**
 * CanAgent HTTP server (server mode) — wraps the agent core and serves the UI.
 * Spawned by the Electron main process (or runnable standalone):
 *   node dist/server/server.js [--port N] [--dir workspace]
 */
import http from "node:http";
import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import zlib from "node:zlib";
import { URL } from "node:url";

import { loadConfig, saveConfigPartial, configPath, projectRoot, describeEnvOverrides, storedApiKeyIsSealed, validateBaseURLChange, endpointPort, type Config } from "../config";
import { applyDataDirChange, defaultPlatformDataDir, resolveInstallDataDir } from "../util/installkey";
import { resetSecretBoxCache } from "../util/secretbox";
import { Agent } from "../agent/agent";
import { ServerUi } from "./ui";
import { getCwd, setWorkspace } from "../runtime";
import { loadPlugins } from "../plugins/loader";
import { discoverSkills } from "../plugins/skills";
import { nativePluginMetas } from "../plugins";
import { attachPanelStream, ensureBrowserRunning, browserPanelInput, browserPanelNavigate } from "../plugins/browser/tools";
import { getUsage, resetUsage, type NativeToolCall } from "../providers/openai";
import { createProvider } from "../providers/factory";
import { ensureSnapshotRepo, listSnapshots, undoLastSnapshot } from "../snapshot";
/* sessionRowsToMsgs moved to sessionStore.ts (timeline-restore fix — pure
 * module, unit-testable without booting the server). */
import { SessionStore, sessionRowsToMsgs } from "../sessionStore";
import { createTurnRecorder, listTurns, readTurn, redactSecrets, safeTurnName, type TurnRecorder } from "./telemetry";
// F3: the local API token gate — pure helpers, unit-tested without booting.
import { needsToken, presentedToken, tokenMatches } from "./auth";
// F4: OS-handoff launch safety (fs/act "open" allowlist).
import { isSafeOpenTarget } from "../util/launch-safety";
import { ensureHiddenDir, ensureHiddenDirSync } from "../util/hiddenDir";

/* ─── args + bootstrap ─────────────────────────────────────────── */

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

const cwdArg = argValue("--dir");
if (cwdArg) setWorkspace(cwdArg);

let cfg = loadConfig();

/** ENDPOINT-PORT SHIELD (live RCA 2026-11-12): ports the model endpoint
 *  itself listens on (parsed from baseURL) — the interactive terminal's
 *  classifier refuses commands that would LISTEN on one of them, exactly
 *  like the bash tool. Read fresh each call: cfg mutates on settings saves. */
function endpointPorts(): number[] {
  const p = endpointPort(cfg.baseURL);
  return p === null ? [] : [p];
}
// Restore the persisted workspace (picked in the desktop app in a previous run)
if (!cwdArg && cfg.workspace) {
  try { setWorkspace(cfg.workspace); } catch { /* folder moved/deleted — ignore */ }
}
const ui = new ServerUi((ev) => liveEmit?.(ev));
const agent = new Agent(cfg, ui);
const provider = () => createProvider(cfg);

// DYNAMIC WORKFLOWS (ROADMAP: dynamic-workflows engine) — wire the runtime to
// this server's tool registry, config, workspace and live SSE bus. The engine
// holds NO import back into tools (injected here), so there is no cycle.
import { workflowEngine } from "../workflow/engine";
import { TOOLS } from "../tools";
import { classifyBashCommand } from "../tools/bashguard";

// F3: the token ALWAYS gates the local API — Electron provides it via env
// (CANAGENT_SERVER_TOKEN); standalone generates one at boot and prints it
// once (the CANAGENT_API_TOKEN line in the listen block).
const SERVER_TOKEN = process.env.CANAGENT_SERVER_TOKEN || crypto.randomBytes(24).toString("hex");
workflowEngine.configure({
  tools: TOOLS,
  getCfg: () => cfg,
  getCwd,
  emit: (ev) => liveEmit?.(ev),
});
workflowEngine.loadPersisted();

let busy = false;
let abortController: AbortController | null = null;
let liveEmit: ((ev: unknown) => void) | null = null;
/* ROADMAP 2.2 — telemetry recorder for the LIVE chat turn (null = idle/off). */
let turnRecorder: TurnRecorder | null = null;

/* ─── steering queue (pending messages typed while the agent runs) ───
 * The user keeps typing during a turn; queued texts are injected as REAL
 * user turns after the current run settles (drain loop inside the same
 * /api/chat SSE stream — the UI keeps listening, no disconnect, no session
 * interruption). The model reads each injected note as its latest message,
 * which the anti-drift law already treats as the current task. */
let steerQueue: Array<{ id: string; text: string }> = [];
let steerSeq = 0;

/* ─── sessions (stored per-workspace in .sessions/) ─────────────── */

function sessionsDir(): string {
  return path.join(getCwd(), ".sessions");
}

/** ROADMAP 0.6: every session-file operation goes through the store —
 *  version-before-overwrite, trash-on-delete, restore. Rebuilt when the
 *  workspace changes. */
let sessionStore = new SessionStore(getCwd());

/** The auto-save destination for the CURRENT conversation (null → create on next turn). */
let currentSessionFile: string | null = null;

/** ROADMAP 1.5: session-scoped agent mode (build = full access, plan = read-only). */
let agentMode: "build" | "plan" = "build";

async function listSessions(): Promise<Array<{ name: string; created: string; messages: number }>> {
  return sessionStore.list();
}

/** Auto-save the current conversation to disk (upsert of the same file).
 *  ROADMAP 0.6: overwrites are versioned by the store — a corrupted or lost
 *  auto-save no longer destroys the previous state. */
async function persistSession(): Promise<string | null> {
  void persistTaskState(); // ROADMAP 1.1: sidecar rides with every save checkpoint
  void persistGoalAnchor(); // GOAL ANCHOR (final audit P1): the rotated anchor rides too
  const msgs = agent.visibleMessages();
  if (!msgs.length) return currentSessionFile;
  try {
    if (!currentSessionFile) {
      currentSessionFile = `auto-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    }
    await sessionStore.persist(currentSessionFile, msgs);
  } catch (e) {
    // ITEM 1 CONFIRMATION (bench 0): a failed auto-save is LOGGED, never silent
    // — the user must know the session file may be stale.
    ui.warn(`⚠ session auto-save FAILED: ${String((e as Error).message).slice(0, 200)} — the chat continues, but this save is stale.`);
  }
  return currentSessionFile;
}

/* sessionRowsToMsgs lives in sessionStore.ts (timeline-restore fix, 01/11:
 * it used to strip `toolCalls` here — pure tool-call assistant rows came back
 * EMPTY on restore and the whole timeline vanished; now preserved verbatim,
 * pure + unit-testable without booting the server). */

/** Restore the most recent saved conversation (boot + bare-resume anchor).
 *  Returns true when a session was actually loaded. */
async function restoreLastSession(): Promise<boolean> {
  try {
    const files = (await fsp.readdir(sessionsDir())).filter((f) => f.endsWith(".json")).sort().reverse();
    if (!files.length) return false;
    for (const f of files) {
      try {
        // F13: integrity gate — TAMPERED records are refused (and trashed);
        // UNSIGNED legacy records load MARKED (unverified, objective-free).
        const verdict = sessionStore.verify(f);
        if (verdict === "tampered") {
          process.stdout.write(`CANAGENT_SESSION_REFUSED ${f} integrity-check-failed\n`);
          await sessionStore.delete(f); // trash (never unlink) — evidence preserved
          continue;
        }
        const raw = JSON.parse(await fsp.readFile(path.join(sessionsDir(), f), "utf8")) as unknown[];
        const msgs = sessionRowsToMsgs(Array.isArray(raw) ? raw : []);
        // skip empty/bare-nudge leftovers — restoring those recreates the
        // context-less wandering loop (live 31/10 00:47)
        if (!msgs.some((m) => m.role === "user" && !m.content.startsWith("["))) continue;
        agent.loadMessages(msgs, { unverified: verdict === "unsigned" });
        currentSessionFile = f;
        await restoreTaskState(f); // ROADMAP 1.1: the plan-tool state rides with its session
        await restoreGoalAnchor(f); // final audit P1: the rotated goal anchor rides too
        if (verdict === "unsigned") process.stdout.write(`CANAGENT_SESSION_UNSIGNED ${f} — legacy record, loaded unverified\n`);
        process.stdout.write(`CANAGENT_SESSION_RESTORED ${f} ${msgs.length}\n`);
        return true;
      } catch { /* corrupt file — try the next one */ }
    }
    return false;
  } catch { /* no sessions yet — fresh start */ return false; }
}

/* ── ROADMAP 1.1 — TASK-STATE SIDECAR: the plan-tool state is persisted
 *  beside its session file (`<name>.task`) and restored with it — a resumed
 *  conversation knows exactly where it left off. ── */
function taskStateSidecar(name: string): string {
  return path.join(sessionsDir(), `${name}.task`);
}
async function persistTaskState(): Promise<void> {
  const s = agent.getTaskState();
  if (!currentSessionFile || !s) return;
  try {
    await ensureHiddenDir(sessionsDir());
    await fsp.writeFile(taskStateSidecar(currentSessionFile), JSON.stringify(s), "utf8");
  } catch { /* telemetry-grade persistence — never break the turn */ }
}
async function restoreTaskState(name: string): Promise<void> {
  try {
    const raw = JSON.parse(await fsp.readFile(taskStateSidecar(name), "utf8")) as { objective?: string; files?: string; nextStep?: string; openIssue?: string };
    agent.setTaskState(raw);
  } catch {
    agent.clearTaskState(); // no sidecar → no state (fresh conversation)
  }
}

/* ── GOAL ANCHOR SIDECAR (final audit P1, 2026-11-15): the rotated anchor
 *  state (current task + completed/unfinished lists) persisted beside its
 *  session file (`<name>.goal`) and restored with it — a resumed multi-task
 *  session keeps its orientation instead of re-deriving the objective from
 *  the FIRST message (the drift bug the V2 anchor exists to fix). ── */
function goalAnchorSidecar(name: string): string {
  return path.join(sessionsDir(), `${name}.goal`);
}
async function persistGoalAnchor(): Promise<void> {
  if (!currentSessionFile) return;
  try {
    await ensureHiddenDir(sessionsDir());
    await fsp.writeFile(goalAnchorSidecar(currentSessionFile), JSON.stringify(agent.getGoalAnchorState()), "utf8");
  } catch { /* telemetry-grade persistence — never break the turn */ }
}
async function restoreGoalAnchor(name: string): Promise<void> {
  try {
    const raw = JSON.parse(await fsp.readFile(goalAnchorSidecar(name), "utf8")) as { primary?: unknown; completed?: unknown; unfinished?: unknown };
    agent.setGoalAnchorState(raw);
  } catch {
    // no sidecar → the agent's loadMessages seeding (V2: latest user message)
    // stays in charge — same hygiene as clearTaskState
  }
}
// restore AFTER the workspace is known (sessions dir lives inside it)
if (cwdArg || cfg.workspace) {
  void restoreLastSession();
  void ensureSnapshotRepo(getCwd()); // ROADMAP 0.1: shadow repo ready before the first turn
}

function safeSessionName(name: string): string | null {
  if (!/^[\w\-.]+\.json$/.test(name) || name.includes("..")) return null;
  return name;
}

/* ─── helpers ──────────────────────────────────────────────────── */

function json(res: http.ServerResponse, code: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(data);
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 5 * 1024 * 1024) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function sendEvent(res: http.ServerResponse, ev: unknown): void {
  liveEmit = (ev) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(redactWire(ev))}\n\n`);
  };
  res.write(`data: ${JSON.stringify(redactWire(ev))}\n\n`);
}

function sseEmit(res: http.ServerResponse): (ev: unknown) => void {
  return (ev) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(redactWire(ev))}\n\n`);
  };
}

/* WIRE REDACTION (final audit P2, 2026-11-15): the telemetry copy of every
 * event passed redactSecrets — the SSE copy did not, so `cat .env` output
 * rode the stream verbatim inside tool-done meta.outputPreview (up to 600
 * chars of raw tool output) and tool-start carried full args. The SAME
 * string-shaped-secret redaction now runs at the wire boundary, on every
 * field at every depth. The UI only ever renders these values as text. */
function redactWire(ev: unknown): unknown {
  if (typeof ev === "string") return redactSecrets(ev);
  if (Array.isArray(ev)) return ev.map(redactWire);
  if (ev && typeof ev === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(ev as Record<string, unknown>)) out[k] = redactWire(v);
    return out;
  }
  return ev;
}

/* ─── config patching ──────────────────────────────────────────── */

function isValidHttpBaseUrl(raw: string): boolean {
  const v = raw.trim();
  if (v === "") return true;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function patchConfig(patch: Record<string, unknown>): {
  ok: boolean;
  error?: string;
  dataDirMigrated?: boolean;
  dataDirEnvShadowed?: boolean;
} {
  const next: Record<string, unknown> = { ...cfg };
  let dataDirMigrated = false;
  let dataDirEnvShadowed = false;

  if (typeof patch.model === "string") next.model = patch.model;
  if (typeof patch.baseURL === "string") {
    // F9: policy gate — cleartext http to remote hosts refused; a host change
    // while a key is stored requires an explicit confirm (the Settings UI
    // arms it on the second save; a blind local-API attacker cannot).
    const verdict = validateBaseURLChange(cfg.baseURL, patch.baseURL, {
      hasApiKey: Boolean(String(cfg.apiKey ?? "").trim()),
      confirmKeyMove: patch.confirmKeyMove === true,
    });
    if (!verdict.ok) return verdict;
    next.baseURL = patch.baseURL.trim();
  }
  // apiKey: /api/state REDACTS the stored key (deep audit P1-3) — the settings
  // form therefore shows a blank field. A BLANK submission means "keep the
  // stored key"; only a non-empty value overwrites (or clears when none stored).
  if (typeof patch.apiKey === "string") {
    const v = patch.apiKey.trim();
    if (v !== "" || !String(next.apiKey ?? "").trim()) next.apiKey = v;
  }
  if (typeof patch.maxIterations === "number" && patch.maxIterations >= 1 && patch.maxIterations <= 1000) {
    next.maxIterations = Math.floor(patch.maxIterations);
  }
  if (typeof patch.requestTimeoutMs === "number" && patch.requestTimeoutMs >= 5000 && patch.requestTimeoutMs <= 3_600_000) {
    next.requestTimeoutMs = Math.floor(patch.requestTimeoutMs);
  }
  if (patch.maxTokens === null) next.maxTokens = null;
  if (typeof patch.maxTokens === "number" && patch.maxTokens >= 64 && patch.maxTokens <= 1_000_000) {
    next.maxTokens = Math.floor(patch.maxTokens);
  }
  if (patch.contextTokens === null) next.contextTokens = null;
  if (typeof patch.contextTokens === "number" && patch.contextTokens >= 1024 && patch.contextTokens <= 2_000_000) {
    next.contextTokens = Math.floor(patch.contextTokens);
  }
  if (typeof patch.contextCharLimit === "number" && patch.contextCharLimit >= 5_000 && patch.contextCharLimit <= 4_000_000) {
    next.contextCharLimit = Math.floor(patch.contextCharLimit);
  }
  if (patch.samplingMode === "server" || patch.samplingMode === "manual") {
    next.samplingMode = patch.samplingMode;
  }
  if (typeof patch.nativeTools === "boolean") {
    next.nativeTools = patch.nativeTools;
  }
  // Manual sampling overrides: numeric sets the value; null clears/deletes so
  // server defaults apply for that field.
  const patchSampler = (key: string, min: number, max: number) => {
    const v = patch[key];
    if (v === null) {
      delete next[key];
    } else if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) {
      next[key] = v;
    }
  };
  patchSampler("temperature", 0, 2);
  patchSampler("topP", 0, 1);
  patchSampler("minP", 0, 1);
  patchSampler("repeatPenalty", 0.5, 2);
  if (typeof patch.telemetry === "boolean") next.telemetry = patch.telemetry;
  if (patch.lang === "ar" || patch.lang === "en") next.lang = patch.lang;
  if (patch.theme === "dark" || patch.theme === "light" || patch.theme === "system") next.theme = patch.theme;
  if (patch.themeStyle === "monolith" || patch.themeStyle === "editorial" || patch.themeStyle === "mission") {
    next.themeStyle = patch.themeStyle;
  }
  if (patch.timelineStyle === "rail" || patch.timelineStyle === "stack" || patch.timelineStyle === "bento" || patch.timelineStyle === "story") {
    next.timelineStyle = patch.timelineStyle;
  }
  if (typeof patch.timelineAutoCollapse === "boolean") next.timelineAutoCollapse = patch.timelineAutoCollapse;
  if (typeof patch.maskSecrets === "boolean") next.maskSecrets = patch.maskSecrets;
  // ROADMAP 2.4 — nested opt-in fallback: whitelist the FULL object (merged
  // over the current one) and persist the SAME merged object — passing the raw
  // patch would replace the object in the file while runtime stays stale.
  if (patch.fallback && typeof patch.fallback === "object") {
    const p = patch.fallback as Record<string, unknown>;
    const cur = (cfg.fallback ?? {}) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...cur };
    if (typeof p.enabled === "boolean") merged.enabled = p.enabled;
    if (typeof p.baseURL === "string") {
      if (!isValidHttpBaseUrl(p.baseURL)) {
        return { ok: false, error: "fallback.baseURL must be a valid http(s) URL" };
      }
      merged.baseURL = p.baseURL.trim();
    }
    // redaction-aware: blank field keeps the stored fallback key (see above)
    if (typeof p.apiKey === "string") {
      const v = p.apiKey.trim();
      if (v !== "" || !String(cur.apiKey ?? "").trim()) merged.apiKey = v;
    }
    if (typeof p.model === "string") merged.model = p.model;
    next.fallback = merged;
    patch.fallback = merged; // persist the merged object, not the partial patch
  }
  if (patch.permissions && typeof patch.permissions === "object") {
    const p = patch.permissions as Record<string, unknown>;
    const merged = { ...cfg.permissions };
    for (const k of ["bash", "write", "edit", "browser", "computer", "mcp"] as const) {
      const v = p[k];
      if (typeof v === "string" && ["allow", "ask", "deny"].includes(v)) merged[k] = v as Config["permissions"]["bash"];
    }
    next.permissions = merged;
  }
  // BROWSER ENGINE (browser upgrade request 2026-11-04): nested whitelist,
  // merged over the current object and persisted like fallback/reasoning.
  if (patch.browser && typeof patch.browser === "object") {
    const p = patch.browser as Record<string, unknown>;
    const cur = (cfg.browser ?? {}) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...cur };
    if (p.engine === "stealth" || p.engine === "cdp") merged.engine = p.engine;
    if (typeof p.headless === "boolean") merged.headless = p.headless;
    if (typeof p.cdpEndpoint === "string") merged.cdpEndpoint = p.cdpEndpoint.trim();
    next.browser = merged;
  }
  // PLUGIN SYSTEM — settings panel: per-plugin allow list + master gate.
  // SAME rule as fallback: validate, merge into the FULL object, persist the
  // merged object. A changed allow/enabled triggers a LIVE plugin reload
  // (no restart) — the server 409-busy-guards this endpoint.
  let pluginsChanged = false;
  if (patch.plugins && typeof patch.plugins === "object") {
    const p = patch.plugins as Record<string, unknown>;
    const prev = (cfg.plugins ?? {}) as NonNullable<Config["plugins"]>;
    const merged: NonNullable<Config["plugins"]> = { ...prev };
    if (typeof p.enabled === "boolean") merged.enabled = p.enabled;
    if (Array.isArray(p.allow)) {
      const arr = p.allow.map(String);
      const prevArr = Array.isArray(prev.allow) ? prev.allow : null;
      if (prevArr === null || arr.join("\u0000") !== prevArr.join("\u0000")) pluginsChanged = true;
      merged.allow = arr;
    }
    if (typeof p.skillMaxChars === "number") merged.skillMaxChars = p.skillMaxChars;
    if (typeof p.browserHeadless === "boolean") merged.browserHeadless = p.browserHeadless;
    if (Array.isArray(p.allowSkills)) {
      const as = p.allowSkills.map((s) => String(s).trim()).filter(Boolean);
      const prevAs = Array.isArray(prev.allowSkills) ? prev.allowSkills : [];
      if (as.join("\u0000") !== prevAs.join("\u0000")) pluginsChanged = true;
      merged.allowSkills = as;
    }
    if (typeof p.workflowsEnabled === "boolean") {
      if ((prev.workflowsEnabled === true) !== p.workflowsEnabled) pluginsChanged = true;
      merged.workflowsEnabled = p.workflowsEnabled;
    }
    if ((merged.enabled !== false) !== (prev.enabled !== false)) pluginsChanged = true;
    next.plugins = merged;
    patch.plugins = merged;
  }

  // REASONING CONTROLLER — off/low/medium/high, deep-merged and live.
  if (patch.reasoning && typeof patch.reasoning === "object") {
    const p = patch.reasoning as Record<string, unknown>;
    const prev = (cfg.reasoning ?? {}) as NonNullable<Config["reasoning"]>;
    const merged: NonNullable<Config["reasoning"]> = { ...prev };
    if (typeof p.level === "string" && ["off", "low", "medium", "high"].includes(p.level)) {
      merged.level = p.level as NonNullable<Config["reasoning"]>["level"];
    }
    next.reasoning = merged;
    patch.reasoning = merged;
  }

  // OPT-IN SUBAGENTS — explorer (default) | sequential | parallel, deep-merged.
  if (patch.subagents && typeof patch.subagents === "object") {
    const p = patch.subagents as Record<string, unknown>;
    const prev = (cfg.subagents ?? {}) as NonNullable<Config["subagents"]>;
    const merged: NonNullable<Config["subagents"]> = { ...prev };
    if (typeof p.mode === "string" && ["explorer", "sequential", "parallel"].includes(p.mode)) {
      merged.mode = p.mode as NonNullable<Config["subagents"]>["mode"];
    }
    if (p.maxWorkers === 2 || p.maxWorkers === 3) {
      merged.maxWorkers = p.maxWorkers;
    }
    if (typeof p.isolateWorktrees === "boolean") merged.isolateWorktrees = p.isolateWorktrees;
    if (typeof p.reviewerReadOnly === "boolean") merged.reviewerReadOnly = p.reviewerReadOnly;
    next.subagents = merged;
    patch.subagents = merged;
  }

  // Custom AppData / per-install data directory (install.key + stealth browser-profile)
  if (typeof patch.dataDir === "string" || patch.dataDir === null) {
    const rawDataDir = patch.dataDir === null ? "" : patch.dataDir.trim();
    const curDataDir = String(cfg.dataDir ?? "").trim();
    if (rawDataDir !== curDataDir) {
      const moved = applyDataDirChange(rawDataDir, { workspaceDir: getCwd() });
      if (!moved.ok) return { ok: false, error: moved.error };
      resetSecretBoxCache();
      next.dataDir = moved.savedDir;
      patch.dataDir = moved.savedDir;
      dataDirMigrated = moved.keyMigrated;
      dataDirEnvShadowed = moved.envShadowed;
      // If the target folder already had a different install.key, re-seal any
      // in-memory plaintext API keys so they remain readable under the active key.
      if (moved.keyChanged) {
        if (typeof next.apiKey === "string" && next.apiKey !== "") patch.apiKey = next.apiKey;
        if (next.roles && typeof next.roles === "object") patch.roles = next.roles;
      }
    } else {
      delete patch.dataDir;
    }
  }

  const endpointChanged = cfg.baseURL !== next.baseURL || cfg.model !== next.model;
  cfg = next as unknown as Config;
  saveConfigPartial(patch as Partial<Config>);
  agent.setConfig(cfg);
  if (endpointChanged) agent.probeServerContext(true);
  if (pluginsChanged) void agent.reloadPlugins().catch(() => { /* next run() re-ensures */ });
  return { ok: true, dataDirMigrated, dataDirEnvShadowed };
}

/* ─── static files ─────────────────────────────────────────────── */

const UI_DIR = path.join(__dirname, "..", "..", "ui");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function serveStatic(res: http.ServerResponse, rel: string, authed: boolean): boolean {
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const file = path.join(UI_DIR, safe);
  if (!file.startsWith(UI_DIR)) return false;
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch {
    return false;
  }
  const headers: Record<string, string> = {
    "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream",
    "Cache-Control": "no-cache",
  };
  // F3 FIX (deep dive 2026-11-15): the ca_token cookie IS the API credential —
  // it must never be handed to a caller that cannot already present a valid
  // token (any local process could harvest it from an unauthenticated GET /).
  // The bundled Electron shell loads index.html with #token=… and the UI
  // bootstraps the cookie from that fragment; unauthenticated callers still
  // receive the page (useless without the credential).
  if (safe === "index.html" && authed) {
    headers["Set-Cookie"] = `ca_token=${SERVER_TOKEN}; Path=/; HttpOnly; SameSite=Strict`;
  }
  res.writeHead(200, headers);
  res.end(data);
  return true;
}

/* ─── document text extraction (chat attachments) ────────────────
 * Zero-dependency: DOCX = zip central-directory walk + inflateRaw of
 * word/document.xml + XML strip; PDF = stream decode (Flate) + scrape of
 * Tj/TJ text-show operators. Best-effort by design — a failure returns an
 * error the UI shows on the chip, never breaks the chat. */

function extractDocxText(buf: Buffer): string {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("docx: not a zip archive");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString("utf8");
    if (name === "word/document.xml") {
      const lnLen = buf.readUInt16LE(lho + 26);
      const leLen = buf.readUInt16LE(lho + 28);
      const data = buf.slice(lho + 30 + lnLen + leLen, lho + 30 + lnLen + leLen + csize);
      const xml = (method === 0 ? data : zlib.inflateRawSync(data)).toString("utf8");
      return xml
        .replace(/<w:tab[^>]*\/>/g, "\t")
        .replace(/<\/w:p>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'").replace(/&amp;/g, "&")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
    off += 46 + nameLen + extraLen + commLen;
  }
  throw new Error("docx: word/document.xml not found");
}

function extractPdfText(buf: Buffer): string {
  const raw = buf.toString("latin1");
  let corpus = "";
  const re = /stream\r?\n([\s\S]*?)endstream/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    let chunk = m[1];
    try { chunk = zlib.inflateSync(Buffer.from(chunk, "latin1")).toString("latin1"); }
    catch { /* plain stream — use as-is */ }
    corpus += chunk + "\n";
  }
  if (!corpus.trim()) corpus = raw; // uncompressed PDF — scrape everything
  const out: string[] = [];
  const opRe = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|TJ)|\[((?:[^\]\\]|\\.)*)\]\s*TJ/g;
  let om: RegExpExecArray | null;
  while ((om = opRe.exec(corpus)) !== null) {
    const seg = om[2] !== undefined
      ? [...om[2].matchAll(/\(((?:\\.|[^\\())])*)\)/g)].map((x) => x[1]).join("")
      : om[1];
    if (seg && seg.trim()) out.push(seg);
  }
  const text = out
    .join(" ")
    .replace(/\\([0-7]{1,3})/g, (_x, o: string) => String.fromCharCode(parseInt(o, 8)))
    .replace(/\\([()\\])/g, "$1")
    .replace(/\\[nrtbf]/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return text.length >= 8 ? text : ""; // below this it is metadata junk, not text
}

/* ─── routes ───────────────────────────────────────────────────── */

/* ── LIVE TERMINAL ENGINE (panel request 2026-11-04; REAL PTY 2026-11-05) ──
 *  Each session is a REAL Windows console via ConPTY (@lydell/node-pty ships
 *  prebuilt binaries — no compiler needed): the shell sees an actual console,
 *  so colors, ↑/↓ command history, Tab completion, interactive prompts
 *  (python REPL, del Y/N) and full TUI apps all work, rendered by xterm.js.
 *  FALLBACK: when the pty module cannot load, sessions degrade to the old
 *  piped cmd.exe (line-based input, no escape codes) — same routes, same
 *  UI, flagged `engine:"pipe"` so the client knows which input mode to use. */
interface TermSession {
  id: string;
  cwd: string;
  engine: "pty" | "pipe";
  child: any; // pty.IPty | ChildProcess
  chunks: Array<{ seq: number; text: string }>;
  nextSeq: number;
  waiters: Set<(c: { seq: number; text: string }) => void>;
  dead: boolean;
  cols: number;
  rows: number;
  lineBuf?: string;
}
const TERM_MAX_CHUNKS = 400;
/** SESSION CAP (deep dive 2026-11-15): /api/term/new spawns a real ConPTY per
 *  call — without a cap, a looped client exhausts processes/memory. Dead tabs
 *  are reaped first; only live sessions count against the limit. */
const TERM_MAX_SESSIONS = 8;
let fsClipboard = ""; // panel file-tree copy/paste (absolute path of the copied file)
const terms = new Map<string, TermSession>();

// REAL CONSOLE (2026-11-05 user request: "make it a full real terminal"):
// load the prebuilt pty binding ONCE; a load failure is not fatal — the
// piped engine below keeps the terminal functional (just not interactive).
let ptyMod: { spawn: (...a: unknown[]) => any } | null = null;
try {
  // VENDORED FIRST (.tools/office-engines — the wipe-proof vault): the
  // project's node_modules is dev-optional and has been wiped repeatedly by
  // an external process; the real terminal must not depend on its existence.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ptyMod = require(path.resolve(__dirname, "..", "..", "..", ".tools", "office-engines", "node_modules", "@lydell", "node-pty"));
} catch {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ptyMod = require("@lydell/node-pty");
  } catch {
    ptyMod = null; // fallback: piped cmd.exe
  }
}

function termBroadcast(t: TermSession, text: string): void {
  // strip form-feed (cls emits \f on a piped console — meaningless in a DOM
  // terminal and rendered as a junk glyph at the top of the cleared view)
  text = text.replace(/\f/g, "");
  const c = { seq: t.nextSeq++, text };
  t.chunks.push(c);
  if (t.chunks.length > TERM_MAX_CHUNKS) t.chunks.splice(0, t.chunks.length - TERM_MAX_CHUNKS);
  for (const w of t.waiters) {
    try { w(c); } catch { /* waiter gone */ }
  }
}

function termCreate(cwd: string): TermSession {
  const id = "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const cols = 80, rows = 24;
  let child: any;
  let engine: "pty" | "pipe" = "pipe";
  if (ptyMod) {
    // REAL CONSOLE: conpty hands cmd.exe a genuine console — history, tab,
    // colors and interactive programs all behave exactly like a real one.
    engine = "pty";
    child = ptyMod.spawn("cmd.exe", ["/K", "chcp 65001 > nul"], {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env: { ...process.env, PROMPT: "$P$G" } as Record<string, string>,
    });
  } else {
    child = spawn("cmd.exe", ["/Q", "/K", "chcp 65001 > nul"], {
      cwd,
      windowsHide: true,
      env: { ...process.env, PROMPT: "$P$G" },
    });
  }
  const t: TermSession = { id, cwd, engine, child, chunks: [], nextSeq: 0, waiters: new Set(), dead: false, cols, rows };
  terms.set(id, t);
  const dec = new StringDecoder("utf8");
  if (engine === "pty") {
    child.onData((d: string) => termBroadcast(t, d));
    child.onExit(({ exitCode }: { exitCode: number }) => {
      t.dead = true;
      termBroadcast(t, `\r\n[terminal exited (code=${exitCode}) — this tab is closed]\r\n`);
    });
  } else {
    child.stdout?.on("data", (d: Buffer) => termBroadcast(t, dec.write(d)));
    child.stderr?.on("data", (d: Buffer) => termBroadcast(t, dec.write(d)));
    child.on("exit", (code: number) => {
      t.dead = true;
      termBroadcast(t, `\r\n[terminal exited (code=${code}) — this tab is closed]\r\n`);
    });
  }
  termBroadcast(t, `CanAgent terminal — ${cwd}\r\n`);
  return t;
}

function termKill(t: TermSession): void {
  if (t.dead) { terms.delete(t.id); return; }
  t.dead = true;
  try { t.child.kill(); } catch { /* already gone */ }
  terms.delete(t.id);
}

interface TreeNode {
  name: string; rel: string; dir: boolean; children?: TreeNode[]; truncated?: boolean;
}
const TREE_SKIP = new Set(["node_modules", ".git", ".canagent", ".sessions", "__pycache__", ".venv", "venv", ".pytest_cache", ".mypy_cache"]);
function buildTree(root: string): TreeNode {
  const out: TreeNode = { name: path.basename(root) || root, rel: "", dir: true, children: [] };
  let budget = 2500;
  const walk = (abs: string, rel: string, node: TreeNode, depth: number): void => {
    if (depth > 6 || budget <= 0) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    let shown = 0;
    for (const e of entries) {
      if (budget <= 0) { node.truncated = true; break; }
      if (e.name.startsWith(".") && e.name !== ".test" && e.name !== ".tools") { /* hidden junk — skip */ continue; }
      if (TREE_SKIP.has(e.name)) continue;
      if (shown >= 200) { node.truncated = true; break; }
      shown++;
      budget--;
      const childRel = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) {
        const child: TreeNode = { name: e.name, rel: childRel, dir: true, children: [] };
        node.children!.push(child);
        walk(path.join(abs, e.name), childRel, child, depth + 1);
      } else {
        node.children!.push({ name: e.name, rel: childRel, dir: false });
      }
    }
  };
  walk(root, "", out, 0);
  return out;
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const p = url.pathname;

  // ── HOST & ORIGIN VALIDATION (deep audit 2026-11-04 P1-3 + CSRF guard) ──
  // 1) DNS-rebinding defense: localhost-only Host allowlist.
  // 2) Cross-site request defense: if a browser sends Origin or Sec-Fetch-Site
  //    on a state-changing API call, require a localhost Origin and reject
  //    cross-site fetches (blocks drive-by POSTs from external tabs).
  {
    const host = String(req.headers.host ?? "").toLowerCase().trim();
    const hostname = host.split(":")[0];
    if (hostname !== "localhost" && hostname !== "127.0.0.1" && hostname !== "[::1]" && hostname !== "::1") {
      return json(res, 403, { error: "host not allowed (localhost-only server)" });
    }
    if (p.startsWith("/api/") && req.method !== "GET" && req.method !== "HEAD") {
      const origin = String(req.headers.origin ?? "").trim();
      if (origin) {
        let originHost = "";
        try { originHost = new URL(origin).hostname.toLowerCase(); } catch { originHost = "invalid"; }
        if (originHost !== "localhost" && originHost !== "127.0.0.1" && originHost !== "[::1]" && originHost !== "::1") {
          return json(res, 403, { error: "origin not allowed (cross-origin request blocked)" });
        }
      }
      const fetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase().trim();
      if (fetchSite === "cross-site") {
        return json(res, 403, { error: "cross-site request blocked" });
      }
    }

    // F3 (production hardening 2026-11-11): the token gates EVERY /api/*
    // request — the old gate covered non-GET only, so ANY local process could
    // read the conversation (/api/history), file trees, the live terminal
    // SSE, the browser screencast and telemetry replays with zero auth. The
    // data-free liveness probe /api/health stays open (supervisor/reconnect
    // use it, it exposes no credentials or content). The bundled UI
    // authenticates transparently: the ca_token cookie is set on the
    // index.html response and rides every same-origin fetch/EventSource;
    // non-browser clients pass X-CanAgent-Token.
    if (needsToken(p, req.method)) {
      if (!tokenMatches(presentedToken(req.headers), SERVER_TOKEN)) {
        return json(res, 403, { error: "unauthorized: invalid or missing server token" });
      }
    }
  }

  // static
  if (req.method === "GET" && !p.startsWith("/api/")) {
    const authed = tokenMatches(presentedToken(req.headers), SERVER_TOKEN);
    if (p === "/" && serveStatic(res, "index.html", authed)) return;
    if (serveStatic(res, p.slice(1), authed)) return;
  }

  try {
    if (p === "/api/state" && req.method === "GET") {
      // SECRETS REDACTION (deep audit P1-3): the UI needs the config to
      // render settings — it does NOT need the credentials. Strip them at
      // the source so no endpoint ever hands the apiKey back out; the
      // booleans let the form show a "stored" hint instead of the value.
      // final-audit 4 P1: roles redacted wholesale — RoleRef.apiKey
      // (advisor/explorer) is a credential too, and neither endpoint used it.
      const { apiKey: _k, fallback: _f, roles: _roles, ...publicCfg } = cfg;
      const dd = resolveInstallDataDir();
      return json(res, 200, {
        cwd: getCwd(),
        cwdChosen: Boolean(cwdArg || cfg.workspace),
        mode: agentMode,
        config: publicCfg,
        dataDirInfo: {
          configured: String(cfg.dataDir ?? ""),
          effective: dd.dir,
          source: dd.source,
          defaultDir: defaultPlatformDataDir(),
        },
        hasApiKey: Boolean(String(cfg.apiKey ?? "").trim()),
        hasFallbackApiKey: Boolean(String((cfg.fallback as { apiKey?: string } | undefined)?.apiKey ?? "").trim()),
        busy,
        pendingApproval: ui.hasPendingApproval(),
        // F5: non-null when AGENT_* env vars silently beat the config file —
        // the UI surfaces it once as a warning banner.
        envOverride: describeEnvOverrides(),
        // F9: the at-rest sealing hint (Settings shows "stored encrypted").
        apiKeySealed: storedApiKeyIsSealed(),
        serverCtxTokens: agent.getServerCtxTokens(),
        taskState: agent.getTaskState(),
        queue: steerQueue, // pending steering notes — the UI re-renders chips after refresh
      });
    }

    /* ─── dynamic workflows runs center (UI) ─── */
    if (p === "/api/workflows" && req.method === "GET") {
      return json(res, 200, { ok: true, runs: workflowEngine.listRuns() });
    }
    if (p === "/api/workflows/stop" && req.method === "POST") {
      // MUST match before /api/workflows/:id
      const body = await readBody(req);
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return json(res, 400, { ok: false, error: "missing id" });
      const ok = await workflowEngine.stop(id);
      return json(res, 200, { ok });
    }
    if (p.startsWith("/api/workflows/") && req.method === "GET") {
      const id = decodeURIComponent(p.slice("/api/workflows/".length));
      const snap = workflowEngine.snapshot(id);
      if (!snap) return json(res, 404, { ok: false, error: "run not found" });
      return json(res, 200, { ok: true, run: snap });
    }

    /* ─── steering queue routes ─── */
    if (p === "/api/queue" && req.method === "POST") {
      const body = await readBody(req);
      const text = typeof body.message === "string" ? body.message.trim() : "";
      if (!text) return json(res, 400, { ok: false, error: "empty message" });
      const id = `q${Date.now()}_${++steerSeq}`;
      steerQueue.push({ id, text });
      return json(res, 200, { ok: true, id, queue: steerQueue });
    }
    if (p === "/api/queue/remove" && req.method === "POST") {
      const body = await readBody(req);
      steerQueue = steerQueue.filter((q) => q.id !== String(body.id ?? ""));
      return json(res, 200, { ok: true, queue: steerQueue });
    }

    if (p === "/api/history" && req.method === "GET") {
      return json(res, 200, { messages: agent.visibleMessages() });
    }

    // Live workspace scan for the UI's Files panel (flat list, newest first).
    // The panel also self-updates from tool events; this endpoint is the
    // authoritative snapshot (boot restore + periodic reconcile while busy).
    if (p === "/api/files" && req.method === "GET") {
      try {
        const root = getCwd();
        const skip = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "target", "__pycache__", ".venv", ".sessions", ".pytest_cache", ".mypy_cache"]);
        const out: Array<{ path: string; dir: boolean; size?: number; mtime: number }> = [];
        const rec = (d: string, depth: number): void => {
          if (depth > 4 || out.length > 600) return;
          let entries: fs.Dirent[];
          try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
          entries.sort((a, b) => a.name.localeCompare(b.name));
          for (const e of entries) {
            if (skip.has(e.name) || (e.name.startsWith(".") && e.name !== ".env")) continue;
            const full = path.join(d, e.name);
            const rel = path.relative(root, full).replace(/\\/g, "/");
            let mtime = 0, size: number | undefined;
            try { const st = fs.statSync(full); mtime = st.mtimeMs; if (!e.isDirectory()) size = st.size; } catch { /* gone */ }
            out.push({ path: rel, dir: e.isDirectory(), size, mtime });
            if (e.isDirectory()) rec(full, depth + 1);
            if (out.length > 600) return;
          }
        };
        rec(root, 0);
        out.sort((a, b) => b.mtime - a.mtime); // newest-touched first
        return json(res, 200, { cwd: root, files: out });
      } catch (e) {
        return json(res, 500, { error: e instanceof Error ? e.message : String(e), files: [] });
      }
    }

    if (p === "/api/models" && req.method === "GET") {
      try {
        const models = await provider().listModels();
        return json(res, 200, { models });
      } catch (e) {
        return json(res, 200, { models: [], error: e instanceof Error ? e.message : String(e) });
      }
    }

    // ROADMAP 1.5 — AGENT MODE (build | plan): session-scoped read-only toggle.
    if (p === "/api/mode" && req.method === "GET") {
      return json(res, 200, { mode: agentMode });
    }

    // PLUGIN SYSTEM — settings panel data: every discoverable store plugin
    // + the native built-ins, each with its per-plugin active flag (the
    // panel renders ONE checkbox per row; allow semantics: null = all).
    if (p === "/api/plugins" && req.method === "GET") {
      const pcfg = cfg.plugins;
      const allow = Array.isArray(pcfg?.allow) ? pcfg!.allow! : null;
      const root = projectRoot();
      const discovered = loadPlugins(path.join(root, "plugins"), { workspace: getCwd() });
      // F10: absent allow = DEFAULT-DENY at the execution layer — the panel
      // must not advertise inactive-by-default plugins as active.
      const isActive = (name: string) => (allow === null ? false : allow.includes(name));
      const plugins = [
        ...discovered.plugins.map((pl) => ({
          name: pl.name,
          version: pl.version,
          description: pl.description,
          kind: pl.servers.length > 0 ? "mcp" : "skills",
          servers: pl.servers.length,
          // F10: the user sees the exact launch surface before enabling —
          // `node implant.js` must never hide behind a checkbox.
          commands: pl.servers.map((s) => [s.command, ...s.args].join(" ")),
          skills: pl.skillDirs.length,
          tools: 0,
          active: isActive(pl.name),
        })),
        ...nativePluginMetas().map((m) => ({
          name: m.name,
          version: m.version,
          description: m.description,
          kind: "native",
          servers: 0,
          skills: 0,
          tools: m.tools,
          active: isActive(m.name),
        })),
      ];
      // Discover local engine skills + workspace skills (.canagent/skills) so
      // users can explicitly opt into only the skills they want (default-OFF).
      const allowSkills = Array.isArray(pcfg?.allowSkills) ? pcfg!.allowSkills! : [];
      const allowSkillsSet = new Set(allowSkills.map((s) => s.trim().toLowerCase()));
      const rawSkills = discoverSkills(path.join(root, "skills"), [], path.join(getCwd(), ".canagent", "skills"));
      const skills = rawSkills.map((s) => ({
        name: s.name,
        description: s.description,
        source: s.source,
        active: allowSkillsSet.has(s.name.toLowerCase()),
      }));
      return json(res, 200, {
        enabled: pcfg?.enabled === true,
        allowAll: allow === null, // F10: absent allow now means NOTHING runs — the panel reflects default-deny
        allow,
        allowSkills,
        workflowsEnabled: pcfg?.workflowsEnabled === true,
        plugins,
        skills,
        skipped: discovered.skipped,
      });
    }
    if (p === "/api/mode" && req.method === "POST") {
      // mid-turn switch would change behavior UNDER the running turn
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run before switching mode" });
      const body = await readBody(req);
      const m = body.mode === "plan" ? "plan" : body.mode === "build" ? "build" : null;
      if (!m) return json(res, 400, { ok: false, error: "mode must be build|plan" });
      agentMode = m;
      agent.setMode(m);
      return json(res, 200, { ok: true, mode: agentMode });
    }

    // BROWSER SIDE PANEL — opening the tab starts the managed browser right
    // away (spawn/adopt + one page) so the live mirror comes up instantly.
    if (p === "/api/browser/open" && req.method === "POST") {
      try {
        const info = await ensureBrowserRunning();
        return json(res, 200, { ok: true, url: info.url, title: info.title });
      } catch (e) {
        return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    // BROWSER SIDE PANEL — the embedded browser is INTERACTIVE: user
    // clicks/scroll/keys from the panel arrive as real page events.
    if (p === "/api/browser/input" && req.method === "POST") {
      const body = await readBody(req);
      try {
        const result = await browserPanelInput(String(body.action ?? ""), (body.args ?? body) as Record<string, unknown>);
        return json(res, 200, { ok: true, result });
      } catch (e) {
        return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (p === "/api/browser/navigate" && req.method === "POST") {
      const body = await readBody(req);
      try {
        let url = String(body.url ?? "").trim();
        if (url && !/^[a-z]+:\/\//i.test(url) && !url.startsWith("about:")) url = "https://" + url;
        const info = await browserPanelNavigate(url);
        return json(res, 200, { ok: true, url: info.url, title: info.title });
      } catch (e) {
        return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    // BROWSER SIDE PANEL — live screencast of the managed browser's current
    // tab (JPEG frames over SSE). Honest "closed" event when the browser is
    // not running — opening the panel never spawns a browser.
    if (p === "/api/browser/stream" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      let closed = false;
      let stop: (() => void) | null = null;
      const send = (ev: unknown) => {
        if (!closed && !res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      };
      try {
        stop = await attachPanelStream(
          (data) => send({ type: "frame", data }),
          (info) => send({ type: "meta", url: info.url, title: info.title }),
        );
      } catch (e) {
        send({ type: "closed", error: e instanceof Error ? e.message : String(e) });
        res.end();
        return;
      }
      const hb = setInterval(() => {
        if (!closed) res.write(": hb\n\n");
      }, 15_000);
      // DISCONNECT (final-audit 4 P2): on client abort only `res` emits
      // "close" (the Node experiment documented at the /api/chat handler) —
      // the old `req` listener left closed=false forever, the heartbeat
      // running, and attachPanelStream pushing JPEG frames into a destroyed
      // socket. Mirror the /api/chat pattern. The live path never calls
      // res.end() itself, so any close here is a disconnect.
      res.on("close", () => {
        closed = true;
        clearInterval(hb);
        stop?.();
      });
      return;
    }

    /* ── FILE TREE CONTEXT ACTIONS (2026-11-05: open/edit/copy/paste/trash) ── */
    if (p === "/api/fs/act" && req.method === "POST") {
      const body = (await readBody(req)) as { act?: string; rel?: string };
      const act = String(body.act ?? "");
      const rel = String(body.rel ?? "").replace(/\\/g, "/");
      const root = path.resolve(getCwd());
      const abs = path.resolve(root, rel);
      const inside = path.relative(root, abs);
      if (!rel || inside.startsWith("..") || path.isAbsolute(inside)) {
        return json(res, 200, { ok: false, error: "path outside workspace" });
      }
      try {
        if (act === "open") {
          // F4: "open" hands the file to the OS default handler — on a
          // model-writable workspace that is one user click away from
          // executing a planted .bat/.url/.lnk (fs/act bypasses the bash/
          // write approval flow entirely). Strict non-executable allowlist;
          // "edit" (notepad — never executes what it shows) stays as-is.
          if (!isSafeOpenTarget(abs)) {
            return json(res, 200, {
              ok: false,
              error:
                "open refused: ." + path.extname(abs).replace(/^\./, "") +
                " is not opened with the OS handler (executable/script risk). Use edit, or open it manually.",
            });
          }
          spawn("cmd.exe", ["/c", "start", "", abs], { detached: true, windowsHide: true }).unref();
          return json(res, 200, { ok: true });
        }
        if (act === "edit") {
          spawn("notepad.exe", [abs], { detached: true, windowsHide: false }).unref();
          return json(res, 200, { ok: true });
        }
        if (act === "copy") {
          if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
            return json(res, 200, { ok: false, error: "copy works on files" });
          }
          fsClipboard = abs;
          return json(res, 200, { ok: true });
        }
        if (act === "paste") {
          if (!fsClipboard || !fs.existsSync(fsClipboard)) {
            return json(res, 200, { ok: false, error: "clipboard is empty — copy a file first" });
          }
          const dir = fs.statSync(abs).isDirectory() ? abs : path.dirname(abs);
          let dest = path.join(dir, path.basename(fsClipboard));
          if (fs.existsSync(dest)) {
            const ext = path.extname(dest);
            dest = path.join(dir, path.basename(dest, ext) + " (1)" + ext);
          }
          fs.copyFileSync(fsClipboard, dest);
          fsClipboard = "";
          return json(res, 200, { ok: true, dest: path.relative(root, dest) });
        }
        if (act === "trash") {
          const trashDir = path.join(root, ".canagent", "trash");
          ensureHiddenDirSync(trashDir);
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          const dest = path.join(trashDir, path.basename(abs) + "." + stamp);
          fs.renameSync(abs, dest); // safe delete — restorable from .canagent/trash
          return json(res, 200, { ok: true });
        }
        return json(res, 200, { ok: false, error: "unknown act: " + act });
      } catch (e) {
        return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    /* ── FILE TREE (panel Files section — workspace with its real tree) ── */
    if (p === "/api/fs/tree" && req.method === "GET") {
      const root = getCwd();
      return json(res, 200, { ok: true, root, tree: buildTree(root) });
    }

    /* ── FILE VIEWER (safe read-only preview for the sidebar Files panel) ── */
    if (p === "/api/fs/read" && req.method === "GET") {
      const rel = String(url.searchParams.get("rel") ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
      const root = path.resolve(getCwd());
      const abs = path.resolve(root, rel);
      const inside = path.relative(root, abs);
      if (!rel || inside.startsWith("..") || path.isAbsolute(inside)) {
        return json(res, 200, { ok: false, error: "path outside workspace" });
      }
      try {
        if (!fs.existsSync(abs)) {
          return json(res, 200, { ok: false, error: "file not found" });
        }
        const realRoot = fs.realpathSync(root);
        const realAbs = fs.realpathSync(abs);
        const realInside = path.relative(realRoot, realAbs);
        if (realInside.startsWith("..") || path.isAbsolute(realInside)) {
          return json(res, 200, { ok: false, error: "path outside workspace" });
        }
        const st = fs.statSync(realAbs);
        if (st.isDirectory()) {
          return json(res, 200, { ok: false, error: "directory" });
        }
        const name = path.basename(realAbs);
        const ext = path.extname(name).replace(/^\./, "").toLowerCase();
        const imgMimes: Record<string, string> = {
          png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
          gif: "image/gif", webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon",
        };
        if (imgMimes[ext]) {
          const MAX_IMG = 4 * 1024 * 1024;
          if (st.size > MAX_IMG) {
            return json(res, 200, { ok: true, kind: "binary", rel, name, ext, size: st.size, mtimeMs: st.mtimeMs });
          }
          const buf = fs.readFileSync(realAbs);
          return json(res, 200, {
            ok: true,
            kind: "image",
            rel,
            name,
            ext,
            mime: imgMimes[ext],
            dataUrl: `data:${imgMimes[ext]};base64,${buf.toString("base64")}`,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        }
        const MAX_TEXT = 512 * 1024;
        const readLen = Math.min(st.size, MAX_TEXT);
        const buf = Buffer.alloc(readLen);
        if (readLen > 0) {
          const fd = fs.openSync(realAbs, "r");
          try { fs.readSync(fd, buf, 0, readLen, 0); } finally { fs.closeSync(fd); }
        }
        // Detect binary files by scanning the leading 8 KB for NUL bytes
        const probeLen = Math.min(buf.length, 8192);
        let isBinary = false;
        for (let i = 0; i < probeLen; i++) {
          if (buf[i] === 0) { isBinary = true; break; }
        }
        if (isBinary) {
          return json(res, 200, { ok: true, kind: "binary", rel, name, ext, size: st.size, mtimeMs: st.mtimeMs });
        }
        const content = buf.toString("utf8");
        return json(res, 200, {
          ok: true,
          kind: "text",
          rel,
          name,
          ext,
          size: st.size,
          mtimeMs: st.mtimeMs,
          truncated: st.size > MAX_TEXT,
          content,
        });
      } catch (e) {
        return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    /* ── LIVE TERMINAL (panel Terminal section — multi-path sessions) ── */
    if (p === "/api/term/new" && req.method === "POST") {
      // SESSION CAP: reap one dead session if the map is full, then refuse if
      // the limit still binds (the UI tells the user to close a tab).
      if (terms.size >= TERM_MAX_SESSIONS) {
        for (const s of terms.values()) {
          if (s.dead) { termKill(s); break; }
        }
      }
      if (terms.size >= TERM_MAX_SESSIONS) {
        return json(res, 429, { ok: false, error: `terminal session cap (${TERM_MAX_SESSIONS}) reached — close a terminal tab first` });
      }
      // consistent with every other POST route: malformed JSON surfaces as a
      // 500 via the outer catch instead of silently becoming an empty body
      const body = await readBody(req);
      const root = path.resolve(getCwd());
      const rawCwd = String((body as Record<string, unknown>).cwd ?? "").trim();
      let cwd = root;
      if (rawCwd) {
        try {
          const abs = path.resolve(root, rawCwd);
          const rel = path.relative(root, abs);
          if (!rel.startsWith("..") && !path.isAbsolute(rel) && fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
            cwd = abs;
          }
        } catch {
          cwd = root;
        }
      }
      const t = termCreate(cwd);
      // engine tells the UI the input mode: "pty" = raw keystrokes to a real
      // console (xterm.js handles echo/history itself); "pipe" = line-based
      return json(res, 200, { ok: true, id: t.id, cwd: t.cwd, engine: t.engine });
    }
    if (p === "/api/term/resize" && req.method === "POST") {
      // PTY resize (xterm.js FitAddon reports the panel's real cell grid)
      const body = (await readBody(req)) as { id?: string; cols?: number; rows?: number };
      const t = body.id ? terms.get(body.id) : undefined;
      if (!t || t.dead) return json(res, 200, { ok: false, error: "terminal session not found" });
      const cols = Math.max(20, Math.min(500, Math.floor(Number(body.cols) || t.cols)));
      const rows = Math.max(5, Math.min(200, Math.floor(Number(body.rows) || t.rows)));
      t.cols = cols; t.rows = rows;
      try { t.child.resize?.(cols, rows); } catch { /* pipe engine has no resize */ }
      return json(res, 200, { ok: true });
    }
    if (p === "/api/term/list" && req.method === "GET") {
      const list = [...terms.values()].map((t) => ({ id: t.id, cwd: t.cwd, dead: t.dead, engine: t.engine }));
      return json(res, 200, { ok: true, sessions: list });
    }
    if (p === "/api/term/input" && req.method === "POST") {
      const body = (await readBody(req)) as { id?: string; text?: string };
      const t = body.id ? terms.get(body.id) : undefined;
      if (!t || t.dead) return json(res, 200, { ok: false, error: "terminal session not found" });
      const rawText = String(body.text ?? "");
      try {
        if (t.engine === "pty") {
          // Track submitted command lines in PTY mode so DENY-tier destructive commands
          // cannot bypass bashguard via /api/term/input.
          let buf = t.lineBuf ?? "";
          for (const ch of rawText) {
            if (ch === "\x03" || ch === "\x15") {
              buf = "";
            } else if (ch === "\x7f" || ch === "\b") {
              buf = buf.slice(0, -1);
            } else if (ch === "\r" || ch === "\n") {
              const candidate = buf.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").trim();
              buf = "";
              if (candidate) {
                // ENDPOINT-PORT SHIELD (RCA 2026-11-12): the interactive
                // terminal is shielded exactly like the bash tool — binding
                // the model endpoint's port hijacks the LLM traffic.
                const v = classifyBashCommand(candidate, t.cwd, { protectedPorts: endpointPorts() });
                if (v.verdict === "deny") {
                  t.lineBuf = "";
                  try { t.child.write("\x03"); } catch { /* ignore */ }
                  termBroadcast(t, `\r\n[blocked by safety policy: ${v.reason}]\r\n`);
                  return json(res, 200, { ok: false, error: v.reason });
                }
              }
            } else if (ch >= " ") {
              buf += ch;
            }
          }
          t.lineBuf = buf.slice(-2000);
          t.child.write(rawText);
        } else {
          const v = classifyBashCommand(rawText, t.cwd, { protectedPorts: endpointPorts() });
          if (v.verdict === "deny") {
            termBroadcast(t, `\r\n[blocked by safety policy: ${v.reason}]\r\n`);
            return json(res, 200, { ok: false, error: v.reason });
          }
          t.child.stdin?.write(rawText + "\r\n");
        }
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (p === "/api/term/kill" && req.method === "POST") {
      const body = (await readBody(req)) as { id?: string };
      const t = body.id ? terms.get(body.id) : undefined;
      if (t) termKill(t);
      return json(res, 200, { ok: true });
    }
    if (p === "/api/term/stream" && req.method === "GET") {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const id = url.searchParams.get("id") ?? "";
      // RECONNECT (final-audit 4 P2): a native EventSource auto-reconnect
      // re-requests the SAME fixed URL with the `from` captured at open time
      // — the whole tail was replayed and xterm re-printed every chunk.
      // `Last-Event-ID` (sent automatically on reconnect) now wins over the
      // stale query param; every "out" event carries an `id:` line so the
      // browser can report it back.
      const from = (() => {
        const lei = req.headers["last-event-id"];
        if (typeof lei === "string" && lei !== "") {
          const n = Number(lei);
          if (Number.isFinite(n)) return n;
        }
        return Number(url.searchParams.get("from") ?? "-1");
      })();
      const t = terms.get(id);
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      let closed = false;
      const send = (ev: unknown, seq?: number) => {
        if (closed || res.writableEnded) return;
        res.write((seq !== undefined ? `id: ${seq}\n` : "") + `data: ${JSON.stringify(ev)}\n\n`);
      };
      if (!t) {
        send({ type: "gone" });
        res.end();
        return;
      }
      // replay everything after the client's last-seen seq, then go live
      for (const c of t.chunks) {
        if (c.seq > from) send({ type: "out", seq: c.seq, text: c.text }, c.seq);
      }
      const waiter = (c: { seq: number; text: string }) => send({ type: "out", seq: c.seq, text: c.text }, c.seq);
      t.waiters.add(waiter);
      const hb = setInterval(() => { if (!closed) res.write(": hb\n\n"); }, 15_000);
      // DISCONNECT (final-audit 4 P2): res emits "close" on client abort —
      // the old req listener never fired, leaking the heartbeat and the
      // terminal waiter on every mid-stream tab close.
      res.on("close", () => {
        closed = true;
        clearInterval(hb);
        t.waiters.delete(waiter);
      });
      return;
    }

    if (p === "/api/config" && req.method === "POST") {
      // ROADMAP 0.7 — BUSY GUARD: patchConfig calls agent.setConfig, which
      // recreates the provider and can flip wire mode UNDER a running turn.
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run before changing settings" });
      const body = await readBody(req);
      const result = patchConfig(body);
      // final-audit 4 P1: roles redacted wholesale — RoleRef.apiKey
      // (advisor/explorer) is a credential too, and neither endpoint used it.
      const { apiKey: _k, fallback: _f, roles: _roles, ...publicCfg } = cfg;
      const dd = resolveInstallDataDir();
      return json(res, 200, {
        ok: result.ok, error: result.error, config: publicCfg,
        dataDirInfo: {
          configured: String(cfg.dataDir ?? ""),
          effective: dd.dir,
          source: dd.source,
          defaultDir: defaultPlatformDataDir(),
        },
        dataDirMigrated: result.dataDirMigrated === true,
        dataDirEnvShadowed: result.dataDirEnvShadowed === true,
        // redaction flags AFTER the merge (2026-11-05): the settings UI reads
        // these right after saving — a stored key must immediately show as
        // "••• stored" instead of looking wiped
        hasApiKey: Boolean(String(cfg.apiKey ?? "").trim()),
        hasFallbackApiKey: Boolean(String((cfg.fallback as { apiKey?: string } | undefined)?.apiKey ?? "").trim()),
        apiKeySealed: storedApiKeyIsSealed(),
      });
    }

    if (p === "/api/workspace" && req.method === "POST") {
      // BUSY GUARD (same family as the sessions/load swap disaster): switching
      // the workspace mid-turn resets the agent's history UNDER the running
      // turn and retargets the auto-save — the turn keeps writing into a
      // conversation that no longer exists.
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run before switching workspace" });
      const body = await readBody(req);
      const dir = typeof body.dir === "string" ? body.dir : "";
      try {
        setWorkspace(dir);
        cfg = { ...cfg, workspace: dir } as typeof cfg; // remember across restarts
        saveConfigPartial({ workspace: dir });
        agent.resetHistory();
        currentSessionFile = null; // fresh workspace → fresh conversation
        sessionStore = new SessionStore(getCwd()); // ROADMAP 0.6: store follows the workspace
        void ensureSnapshotRepo(getCwd()); // ROADMAP 0.1: shadow repo follows the workspace
        return json(res, 200, { ok: true, cwd: getCwd() });
      } catch (e) {
        return json(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (p === "/api/new" && req.method === "POST") {
      // ROADMAP 0.7 — BUSY GUARD: /api/new resets the agent's history — doing
      // that under a running turn is the sessions-swap disaster family.
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run before starting a new chat" });
      agent.resetHistory();
      agent.clearTaskState(); // ROADMAP 1.1: fresh chat → no stale plan
      currentSessionFile = null; // next message starts a new auto-saved conversation
      resetUsage(); // ROADMAP 0.3: usage telemetry is per-conversation
      return json(res, 200, { ok: true });
    }

    if (p === "/api/chat" && req.method === "POST") {
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run first" });
      // CONCURRENCY FIX (deep dive 2026-11-15): busy used to be set AFTER
      // `await readBody` — two requests in that window both passed the guard,
      // corrupted each other's stream and ran the agent twice. The flag now
      // closes the gate BEFORE the first await; the empty-message early exit
      // and a readBody throw both reopen it.
      busy = true;
      let body: Record<string, unknown>;
      try {
        body = await readBody(req);
      } catch (err) {
        busy = false; // early exit must not wedge the gate
        throw err;
      }
      let message = typeof body.message === "string" ? body.message : "";
      // attachments: [{name, text}] text files append as labeled context
      // blocks; [{name, dataUrl}] IMAGES ride the vision wire (agent.run 3rd
      // param — sent once on the last imaged message, never re-uploaded)
      const chatImages: string[] = [];
      if (Array.isArray(body.attachments)) {
        for (const a of body.attachments as Array<{ name?: unknown; text?: unknown; dataUrl?: unknown }>) {
          if (typeof a?.dataUrl === "string" && a.dataUrl.startsWith("data:image/")) {
            chatImages.push(a.dataUrl);
            continue;
          }
          if (typeof a?.name === "string" && typeof a?.text === "string" && a.text.trim()) {
            message += `\n\n[attached file: ${a.name}]\n${a.text.slice(0, 120_000)}`;
          }
        }
      }
      if (!message.trim()) {
        busy = false; // early exit must not wedge the gate (set before the first await now)
        return json(res, 400, { ok: false, error: "empty message" });
      }

      // BACKGROUND WORKFLOW NOTIFICATION: runs that settled with nobody
      // watching (the turn stopped waiting, the agent was busy elsewhere)
      // surface once, at the start of the next turn — a finished run is never
      // silently lost between turns.
      const settledNotes = workflowEngine.drainSettledNotifications();
      if (settledNotes.length) {
        message +=
          "\n\n[background workflow notification]\n" +
          settledNotes.map((n) => `- workflow run "${n.name}" (${n.id}) ${n.note}`).join("\n");
      }

      busy = true;
      abortController = new AbortController();
      // ROADMAP 2.2 — start the telemetry recorder for this whole /api/chat
      // turn (one JSONL under .sessions/.telemetry/). F5: OPT-IN — recorded
      // only when the user explicitly enabled it in Settings (the config
      // default is off; the old `!== false` read made silence = recording).
      if (cfg.telemetry === true) {
        try {
          turnRecorder = createTurnRecorder(getCwd(), message);
        } catch { /* telemetry must never break the chat */ }
      }
      // EARLY auto-save: the user message enters history the moment run()
      // starts — persist it ~2s in so a crash/force-close mid-turn never
      // loses the fact that this conversation exists (the file the sessions
      // list needs in order to show it immediately).
      setTimeout(() => { if (busy) void persistSession(); }, 2000);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      sendEvent(res, { type: "start" });
      // FORCE-CLOSE POLICY (deep dive 2026-11-15): a vanished reader (tab
      // closed, network drop) is detected here and stops receiving writes —
      // the run CONTINUES HEADLESS by design (mid-turn autosave preserves the
      // transcript for the sessions list) but nothing buffers against a dead
      // socket and no event is emitted into the void.
      let clientGone = false;
      // DISCONNECT SIGNAL FIX (final audit P1, live Node experiment): on a
      // client abort mid-SSE the REQUEST emits no 'close' — only the RESPONSE
      // does (req 'close' fired only after normal completion, so clientGone
      // stayed false and events kept writing into the destroyed socket).
      // Listen on res; writableEnded still distinguishes a normal end.
      res.on("close", () => {
        if (res.writableEnded) return; // normal completion — not a force-close
        clientGone = true;
      });
      // ONE wrapper covers both emit paths: agent events arrive via
      // liveEmit→emit, and the handler's own warn/steer/fatal/done/usage calls
      // use the same local `emit`. Telemetry records before the wire write.
      const rawEmit = sseEmit(res);
      // TL: every wire event carries a per-turn `seq` — the UI logs "[tl]
      // type seq id" for each one, so a wrong timeline order is immediately
      // attributable (server emit order vs client render). The wire order is
      // already guaranteed (synchronous writes, single thread); seq is the
      // proof, not a re-orderer.
      let evSeq = 0;
      const emit = (ev: unknown) => {
        const stamped = ev && typeof ev === "object"
          ? { ...(ev as Record<string, unknown>), seq: ++evSeq }
          : ev;
        if (turnRecorder) {
          try { turnRecorder.record(stamped as Record<string, unknown>); } catch { /* never break the stream */ }
        }
        if (!clientGone) rawEmit(stamped);
      };
      liveEmit = emit;
      // SSE heartbeat — SSE comment lines keep every socket/proxy between the
      // UI and this server alive while tools run silently for minutes
      // (npm install, pytest…). Without it, the stream can be killed as idle.
      // It doubles as a MID-TURN auto-save checkpoint (≤15s loss window when
      // the app is force-closed while the agent is still working).
      const heartbeat = setInterval(() => {
        if (!res.writableEnded && !clientGone) res.write(": ping\n\n");
        if (busy) void persistSession();
      }, 15_000);

      try {
        // RESUME ANCHOR (live 31/10 00:47: a bare "continue" into a fresh
        // session handed the model ZERO task context — it wandered 24
        // lookups, apologized "I'm sorry, but I can't proceed further",
        // looped its analysis channel and burned the whole iteration budget).
        // A bare resume word must RE-ANCHOR to the last meaningful saved
        // conversation instead of letting the model guess the task.
        const RESUME_RE = /^\s*(?:continue|كمل|كمّل|واصل|استمر|استكمال|go on|keep going|resume)\s*[.!؟?]?\s*$/i;
        const hasRealTask = agent.visibleMessages().some((m) => m.role === "user" && !m.content.startsWith("["));
        if (RESUME_RE.test(message) && !hasRealTask) {
          const restored = await restoreLastSession();
          if (!restored) {
            // honest dead-end: nothing to continue ANYWHERE — never let the
            // model improvise a task out of thin air
            agent.turnOutcome = "empty-response";
            emit({ type: "warn", msg: "Nothing to continue: this chat has no task and no previous session holds one. Send the actual task text." });
            return; // finally emits done + settles the turn honestly
          }
          emit({ type: "warn", msg: "Resume anchored: last session restored — continuing its task." });
          // RESUME PROTOCOL (ROADMAP 1.1): a restored transcript with NO plan
          // state gets ONE direct order — record the state first, then act.
          // (Live 31/10: without it the model re-derived everything from scratch.)
          if (!agent.getTaskState()) {
            message +=
              "\n\n[resume protocol] This conversation was restored after an interruption and NO task state is recorded yet. " +
              "Your FIRST action this round: call the plan tool with the objective, per-file statuses, next step and open issue you can derive from the restored transcript. " +
              "Then execute that next step. Do not re-explore what is already known.";
          }
        }
        // If CanAgent booted before the user started their local llama-server (.bat),
        // run a fast localhost-only /props probe now so round 1 budgets against the
        // server's real n_ctx instead of falling back to the legacy char estimate.
        if (!agent.getServerCtxTokens()) {
          await agent.probeServerContextLocal(1200);
        }
        await agent.run(message, abortController.signal, chatImages.length ? chatImages : undefined);
        // STEERING DRAIN: after the turn settles, queued user notes are
        // injected one by one as full follow-up turns in the same stream.
        while (steerQueue.length && !abortController.signal.aborted) {
          const steer = steerQueue.shift()!;
          emit({ type: "steer", text: steer.text, id: steer.id });
          try {
            await agent.run(steer.text, abortController.signal);
          } catch (err) {
            if (abortController.signal.aborted) break;
            emit({ type: "fatal", error: (err instanceof Error ? err.message : String(err)).slice(0, 800) });
            break;
          }
        }
        emit({ type: "final", text: "" }); // UI uses accumulated assistant text
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // HONEST OUTCOME (live 31/10: a fatal 500 model-round crash still sent
        // outcome=completed — the screen said "✔ task completed" over a corpse).
        agent.turnOutcome = "fatal";
        emit({ type: "fatal", error: msg.slice(0, 800) });
      } finally {
        clearInterval(heartbeat);
        const stopped = abortController.signal.aborted;
        // SESSION FLUSH (bench 0, 2026-11-13): the last checkpoint before this
        // point could be a 15s-old heartbeat, and the tail fire-and-forget save
        // raced the client's stop — a process killed right after the stream
        // closed lost the turn's TAIL (the final assistant message missing from
        // the session file; live: bench runs A-2/A-3). The turn is not over
        // until the file holds it: persist BEFORE done goes on the wire, so a
        // client may rely on the session file at done-time.
        await persistSession();
        // Honest turn-end: the UI must NOT print "task completed" when the turn
        // died on an empty response / protocol collapse / skipped verification.
        emit({ type: "done", stopped, outcome: agent.turnOutcome, mode: agentMode });
        // ROADMAP 0.3: per-turn usage telemetry (session-cumulative since /api/new)
        const u = getUsage();
        emit({ type: "usage", requests: u.requests, retries: u.retries, tokensIn: u.tokensIn, tokensOut: u.tokensOut });
        // ROADMAP 2.2: close the JSONL with the honest turn-end summary line.
        if (turnRecorder) {
          try { turnRecorder.endTurn(currentSessionFile); } catch { /* ignore */ }
          turnRecorder = null;
        }
        ui.cancelPendingApproval();
        busy = false;
        abortController = null;
        liveEmit = null;
        res.end();
      }
      return;
    }

    if (p === "/api/approve" && req.method === "POST") {
      const body = await readBody(req);
      const ok = body.ok === true;
      const handled = ui.answerApproval(String(body.id ?? ""), ok);
      return json(res, handled ? 200 : 404, { ok: handled });
    }

    if (p === "/api/stop" && req.method === "POST") {
      ui.cancelPendingApproval();
      abortController?.abort();
      return json(res, 200, { ok: true });
    }

    // ROADMAP 0.3 — HEALTH + USAGE: the UI's reconnect logic and the settings
    // panel probe these instead of dying silently ("Connecting…" forever).
    if (p === "/api/health" && req.method === "GET") {
      // HEALTH PAYLOAD FIX (deep dive 2026-11-15): this is the ONE tokenless
      // endpoint — it must stay data-free as documented. model/baseURL/usage
      // live behind the token on /api/state and /api/usage.
      return json(res, 200, { ok: true });
    }
    if (p === "/api/usage" && req.method === "GET") {
      return json(res, 200, { usage: getUsage() });
    }

    // ROADMAP 2.2 — TELEMETRY: list recorded turns / read one turn's JSONL
    // events for the UI replay player. Read-only; no busy guard needed.
    if (p === "/api/telemetry/list" && req.method === "GET") {
      return json(res, 200, { turns: listTurns(getCwd()) });
    }
    if (p === "/api/telemetry/turn" && req.method === "GET") {
      const q = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("file") ?? "";
      if (!safeTurnName(q)) return json(res, 400, { ok: false, error: "bad telemetry file name" });
      const events = readTurn(getCwd(), q);
      if (!events.length) return json(res, 404, { ok: false, error: "telemetry file not found" });
      return json(res, 200, { file: q, events });
    }

    // ROADMAP 0.1 — SHADOW-GIT SNAPSHOT API: the UI's undo button + snapshot
    // history. Undo is BUSY-GUARDED like every other state mutation: reverting
    // the workspace under a running turn recreates the swap disaster family.
    if (p === "/api/snapshots" && req.method === "GET") {
      return json(res, 200, { snapshots: await listSnapshots(getCwd()) });
    }
    if (p === "/api/undo" && req.method === "POST") {
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run before undoing" });
      const subject = await undoLastSnapshot(getCwd());
      if (!subject) return json(res, 200, { ok: false, error: "nothing to undo" });
      // undo runs BETWEEN turns (busy-guarded) — no SSE stream is live, so the
      // caller's JSON response is the honest channel; the UI renders it.
      return json(res, 200, { ok: true, undone: subject });
    }

    // document → text extraction for chat attachments (PDF / DOCX)
    if (p === "/api/extract" && req.method === "POST") {
      const body = await readBody(req);
      const name = String(body.name ?? "");
      try {
        const buf = Buffer.from(String(body.dataB64 ?? ""), "base64");
        if (!buf.length) throw new Error("empty file");
        if (buf.length > 12 * 1024 * 1024) throw new Error("file too large (max 12MB)");
        let text = "";
        if (/\.docx$/i.test(name)) text = extractDocxText(buf);
        else if (/\.pdf$/i.test(name)) text = extractPdfText(buf);
        else throw new Error("unsupported type (pdf/docx only)");
        if (!text) throw new Error("no extractable text (scanned/image PDF or unusual layout)");
        return json(res, 200, { ok: true, text: text.slice(0, 120_000), truncated: text.length > 120_000 });
      } catch (e) {
        return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (p === "/api/sessions" && req.method === "GET") {
      return json(res, 200, {
        sessions: await listSessions(),
        cwd: sessionsDir(),
        // the conversation the server is currently auto-saving into — the UI
        // marks it active so a brand-new session highlights itself the moment
        // its first auto-file lands
        current: currentSessionFile,
      });
    }

    if (p === "/api/sessions/save" && req.method === "POST") {
      const name = `session-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      await sessionStore.persist(name, agent.visibleMessages());
      return json(res, 200, { ok: true, name, sessions: await listSessions() });
    }

    if (p === "/api/sessions/rename" && req.method === "POST") {
      const body = await readBody(req);
      const name = safeSessionName(String(body.name ?? ""));
      if (!name) return json(res, 400, { ok: false, error: "bad session name" });
      const title = typeof body.title === "string" ? body.title : "";
      const ok = await sessionStore.rename(name, title);
      if (!ok) return json(res, 404, { ok: false, error: "session not found" });
      return json(res, 200, { ok: true, name, title: title.trim().slice(0, 120), sessions: await listSessions() });
    }

    if (p === "/api/sessions/load" && req.method === "POST") {
      // BUSY GUARD (live 31/10: loading a session mid-turn swapped the live
      // agent's history underneath the running turn and retargeted the
      // auto-save — the old session's file got overwritten/deleted and the
      // timeline vanished). Switching sessions requires an idle agent.
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run before switching sessions" });
      const body = await readBody(req);
      const name = safeSessionName(String(body.name ?? ""));
      if (!name) return json(res, 400, { ok: false, error: "bad session name" });
      // F13: integrity gate — tampered refused; unsigned legacy loads marked
      const loaded = await sessionStore.readVerified(name);
      if (!loaded) return json(res, 404, { ok: false, error: "session not found" });
      if (loaded.verdict === "tampered") {
        return json(res, 409, {
          ok: false,
          error: "session file failed the integrity check (signature mismatch) — it was modified outside CanAgent and is refused to protect the conversation context. Restore it from a trusted copy, or start a new session.",
        });
      }
      const msgs = sessionRowsToMsgs(loaded.rows);
      agent.loadMessages(msgs, { unverified: loaded.verdict === "unsigned" });
      currentSessionFile = name; // continuing this conversation keeps auto-saving into the same file
      await restoreTaskState(name); // ROADMAP 1.1: the plan-tool state rides with its session
      await restoreGoalAnchor(name); // final audit P1: the rotated goal anchor rides too
      return json(res, 200, { ok: true, messages: agent.visibleMessages(), taskState: agent.getTaskState(), unverified: loaded.verdict === "unsigned" });
    }

    // ROADMAP 0.6 — TRASH: deleting a session moves it to .sessions/.trash
    // (never unlink) — the lost 72-message timeline can never happen again.
    if (req.method === "DELETE" && p.startsWith("/api/sessions/")) {
      const name = safeSessionName(decodeURIComponent(p.slice("/api/sessions/".length)));
      if (!name) return json(res, 400, { ok: false, error: "bad session name" });
      // ROADMAP 0.7: the RUNNING conversation's file is off-limits mid-turn —
      // the auto-save would recreate it and the trash copy would go stale.
      if (busy && name === currentSessionFile)
        return json(res, 409, { ok: false, error: "agent busy — this session is being auto-saved by the running turn" });
      const ok = await sessionStore.delete(name);
      if (!ok) return json(res, 404, { ok: false, error: "session not found" });
      const trashHit = (await sessionStore.trashList()).find((t) => t.original === name);
      // sidecars ride the session file — a trashed session must not leave its
      // task/goal state behind to hijack a future session of the same name
      for (const ext of [".task", ".goal"]) {
        try { await fsp.rm(path.join(sessionsDir(), `${name}${ext}`), { force: true }); } catch { /* best effort */ }
      }
      if (currentSessionFile === name) currentSessionFile = null; // next turn starts a new conversation file
      return json(res, 200, {
        ok: true,
        trashed: name,
        ...(trashHit ? { trashFile: trashHit.file } : {}),
        sessions: await listSessions(),
      });
    }
    if (p === "/api/sessions/trash" && req.method === "GET") {
      return json(res, 200, { trash: await sessionStore.trashList() });
    }
    if (p === "/api/sessions/trash/restore" && req.method === "POST") {
      if (busy) return json(res, 409, { ok: false, error: "agent busy — stop the current run before restoring" });
      const body = await readBody(req);
      const file = String(body.file ?? "");
      const restored = await sessionStore.restore(file);
      if (!restored) return json(res, 404, { ok: false, error: "trash file not found" });
      return json(res, 200, { ok: true, restored, sessions: await listSessions() });
    }

    return json(res, 404, { error: "not found" });
  } catch (e) {
    return json(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
}

/* ─── listen ───────────────────────────────────────────────────── */

const requestedPort = Number(argValue("--port") ?? 0) || 0;
const server = http.createServer((req, res) => {
  // handle()'s outer catch calls json() → writeHead; a throw AFTER an SSE
  // writeHead (chat/stream routes) would make that second writeHead throw
  // ERR_HTTP_HEADERS_SENT inside the catch itself, and the void-discarded
  // rejection would kill the process (Node 22 default). Absorb it here.
  handle(req, res).catch((err) => {
    try {
      process.stderr.write(`CANAGENT_HANDLER_ERROR ${err?.stack ?? err}\n`);
      if (!res.headersSent) json(res, 500, { error: String((err as Error)?.message ?? err) });
      else res.end();
    } catch { /* socket already gone */ }
  });
});

// PORT RESILIENCE (live 07/11: a stale test server held 8971 and the
// Electron app DIED with an EADDRINUSE dialog — "agent server exited
// early"). On an explicit-port collision, walk UP (port+1 … +20) instead
// of dying; the READY line always carries the ACTUAL bound port and the
// Electron launcher reads it, so the app connects wherever we land.
let portRetries = 0;
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE" && requestedPort !== 0 && portRetries < 20) {
    portRetries++;
    const next = requestedPort + portRetries;
    process.stdout.write(`CANAGENT_PORT_BUSY ${next - 1} — retrying on ${next}\n`);
    server.close();
    server.listen(next, "127.0.0.1");
    return;
  }
  process.stderr.write(`CANAGENT_SERVER_ERROR ${err.stack || err.message}\n`);
  process.exit(1);
});

server.listen(requestedPort, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : requestedPort;
  // PORT CLARITY (5.4 polish, live: a half-dead process held 8971 and the
  // standalone server silently drifted to a random port — say it out loud).
  if (requestedPort !== 0 && port !== requestedPort) {
    process.stdout.write(`CANAGENT_PORT_BUSY ${requestedPort} — serving on ${port} instead\n`);
  }
  process.stdout.write(`CANAGENT_SERVER_READY ${port}${cwdArg ? ` ${getCwd()}` : ""}\n`);
  // F3: standalone boot — hand the token to the human ONCE (the bundled UI
  // needs nothing: index.html sets the ca_token cookie on load; curl/scripts
  // pass it as the X-CanAgent-Token header).
  if (!process.env.CANAGENT_SERVER_TOKEN) {
    process.stdout.write(`CANAGENT_API_TOKEN ${SERVER_TOKEN}\n`);
  }
  // F5: loud, honest boot — environment overrides silently beat the config
  // file (including baseURL, which decides where the conversation and the
  // API key go).
  const envOverride = describeEnvOverrides();
  if (envOverride) process.stdout.write(`CANAGENT_ENV_OVERRIDE ${envOverride}\n`);
  // STARTUP GENERATION-CAP PROBE (radical RCA): a long-running Kobold fills
  // its context and starves every new generation to a few hundred tokens —
  // measure ONCE at boot (async, never blocks) so the user learns in the
  // first minutes instead of after hours of failing tasks.
  setTimeout(() => agent.probeGenerationCap(), 4000);
  // read the server's REAL context size (llama.cpp /props) so prompts are
  // token-budgeted from the first request — never a 400 exceed kill
  agent.probeServerContext();
  // PANEL BOOT (2026-11-05): start the plugin host NOW — the side-panel
  // browser was dead ("browser plugin not loaded yet") until the first task
  void agent.loadPluginsNow().catch(() => { /* plugin failures surface elsewhere */ });
});

process.on("uncaughtException", (err) => {
  // best-effort notify: stdout may already be closed (parent died) — the stderr line below is the guaranteed record
  try { sendEvent(process.stdout as unknown as http.ServerResponse, { type: "fatal", error: String(err) }); } catch { /* fall through to stderr */ }
  process.stderr.write(`uncaught: ${err.stack ?? err}\n`);
});

// A stray floating rejection must not take the server down (Node 22's
// --unhandled-rejections=throw default) — log loudly, keep serving.
process.on("unhandledRejection", (reason) => {
  const stack = reason instanceof Error ? reason.stack : String(reason);
  process.stderr.write(`unhandledRejection: ${stack}\n`);
});

// best-effort final save on graceful shutdown signals (standalone / POSIX —
// on Windows TerminateProcess gives no chance, the 15s heartbeat covers it)
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    // SHUTDOWN ABORT FIX (deep dive 2026-11-15): an in-flight run used to be
    // killed by process.exit() with no abort — the run loop kept mutating the
    // workspace during the save window and no final done event ever reached
    // the client. Abort FIRST so the run unwinds into its honest teardown
    // (snapshot flush + port cleanup), then persist, then exit.
    if (busy && abortController) {
      try { abortController.abort(); } catch { /* best effort */ }
      agent.turnOutcome = agent.turnOutcome === "completed" ? "unverified" : agent.turnOutcome;
    }
    for (const t of terms.values()) termKill(t); // panel terminals: no orphans
    void persistSession().catch((e) => {
      process.stderr.write(`shutdown auto-save failed: ${e instanceof Error ? e.message : String(e)}\n`);
    }).finally(() => process.exit(0));
  });
}
