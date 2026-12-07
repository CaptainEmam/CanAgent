/* CanAgent Eval Harness — runner (ROADMAP 2.1).
 * Zero-dependency CommonJS, mirrors .e2e-capture.cjs patterns.
 *
 * Per task: reset freezer → seed → /api/new → chat (SSE, counted) → verify → result.json
 * At the end: results/summary.json + results/report.md with the ≥7/10 gate.
 *
 * Usage:
 *   node .test/evals/run.cjs --list
 *   node .test/evals/run.cjs --only E01
 *   node .test/evals/run.cjs --dry --only E03      (reset+seed+verify, no chat)
 *   node .test/evals/run.cjs                        (full suite)
 * Flags: --only ID,ID  --port N (4719)  --timeout-min N  --threshold N (7)
 *        --dry  --keep-server  --skip-reset (debug only)
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const LIB = require("./harness-lib.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const EVALS = __dirname;                                     // .test/evals
const DEFAULT_FREEZER = process.env.CANAGENT_EVAL_WORKSPACE || path.join(EVALS, ".workspace");
let FREEZER = DEFAULT_FREEZER;
const LLAMA = process.env.CANAGENT_EVAL_LLM || "http://127.0.0.1:8080";
const IDLE_STOP_SEC = 600;                                   // no data events for 10 min → stop
const VERIFY_TIMEOUT_SEC = 300;                              // per verify step
const PAUSE_BETWEEN_MS = 3000;

// ───────────────────────────── args ─────────────────────────────

function parseArgs(argv) {
  const out = { only: null, stack: null, workspace: null, port: 4719, timeoutMin: null, threshold: 7, dry: false, keepServer: false, skipReset: false, list: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") out.list = true;
    else if (a === "--only") out.only = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--stack") out.stack = argv[++i].trim().toLowerCase();
    else if (a === "--workspace") out.workspace = path.resolve(argv[++i]);
    else if (a === "--port") out.port = Number(argv[++i]);
    else if (a === "--timeout-min") out.timeoutMin = Number(argv[++i]);
    else if (a === "--threshold") out.threshold = Number(argv[++i]);
    else if (a === "--dry") out.dry = true;
    else if (a === "--keep-server") out.keepServer = true;
    else if (a === "--skip-reset") out.skipReset = true;
    else { console.error(`unknown flag: ${a}`); process.exit(2); }
  }
  return out;
}

// ───────────────────────────── helpers ─────────────────────────────

const log = (msg) => console.log(`[eval ${new Date().toTimeString().slice(0, 8)}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  const text = await r.text();
  try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: text }; }
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

function runCmd(cmd, cwd, timeoutSec) {
  return new Promise((resolve) => {
    const repoModules = path.join(ROOT, "node_modules");
    const env = {
      ...process.env,
      NODE_PATH: [repoModules, process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
    };
    const child = spawn(cmd, { shell: true, cwd, env, windowsHide: true });
    let out = "", done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true }); } catch { /* best effort */ }
      resolve({ code: 124, output: out + `\n[verify-timeout after ${timeoutSec}s — possible exit hang]` });
    }, timeoutSec * 1000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("exit", (code) => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ code: code ?? 1, output: out });
    });
  });
}

// aiosqlite 0.22.1 leaves a non-daemon thread per pooled connection → the
// process hangs at exit even after pytest prints its summary. Rewriting
// pytest commands through pytest.main + os._exit makes termination deterministic.
function pytestSafeCmd(cmd) {
  const m = cmd.match(/^python\s+-m\s+pytest\s+(.+)$/);
  if (!m) return cmd;
  return `python -c "import os,sys,pytest; c=pytest.main(sys.argv[1:]); sys.stdout.flush(); sys.stderr.flush(); os._exit(int(c))" ${m[1]}`;
}

function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true });
}

// ───────────────────────────── preflight ─────────────────────────────

async function preflight(args, selectedDefs) {
  log("preflight: node " + process.version);
  fs.mkdirSync(FREEZER, { recursive: true });
  log("preflight: workspace " + FREEZER);
  if (!(await portFree(args.port))) throw new Error(`port ${args.port} is occupied — pick another with --port`);
  const needsPython = selectedDefs.some((d) => (d.stack || "python") === "python");
  if (needsPython) {
    const py = await runCmd("python -c \"import pytest,passlib.context as p; c=p.CryptContext(schemes=['bcrypt']); h=c.hash('x'); assert c.verify('x',h)\"", ROOT, 60);
    if (py.code !== 0) throw new Error(`python/pytest/passlib probe failed (bcrypt<5 pin needed? pip install \"bcrypt<5\"):\n${py.output.slice(-400)}`);
    log("preflight: python + pytest + passlib/bcrypt OK");
  }
  const needsWeb = selectedDefs.some((d) => d.stack === "web");
  if (needsWeb) {
    try { require.resolve("playwright"); log("preflight: playwright OK"); }
    catch { throw new Error("playwright is required for web eval oracles (npm install playwright)"); }
  }
  if (!args.dry) {
    try {
      const h = await fetch(`${LLAMA}/health`, { signal: AbortSignal.timeout(4000) });
      if (h.ok) log("preflight: llama alive on 8080");
      else throw new Error("not ok");
    } catch {
      throw new Error(`llama-server is DOWN on ${LLAMA} — start it first (e.g. llama-server -m <gguf> --port 8080 -c 16384)`);
    }
    const ui = await getJSON("http://127.0.0.1:4711/api/health").catch(() => null);
    if (ui && ui.status === 200 && ui.body && ui.body.busy) throw new Error("a run is BUSY on the UI server (4711) — stop it before evaluating");
    if (ui && ui.status === 200) log("preflight: note — UI server idle on 4711; do NOT drive it during the suite");
  } else {
    log("preflight: --dry → llama/UI checks skipped");
  }
}

// ───────────────────────────── server lifecycle ─────────────────────────────

async function startServer(args) {
  const child = spawn(process.execPath, [path.join(ROOT, "dist", "server", "server.js"), "--port", String(args.port), "--dir", FREEZER], { cwd: ROOT, windowsHide: true });
  const base = `http://127.0.0.1:${args.port}`;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      const h = await getJSON(`${base}/api/health`);
      if (h.status === 200 && h.body.ok) { log(`server ready on ${base}`); return { child, base }; }
    } catch { /* not up yet */ }
  }
  child.kill();
  throw new Error("agent server did not become healthy in 30s");
}

// ───────────────────────────── freezer ops ─────────────────────────────

// HANDOVER protocol step 0 — a python process that SURVIVED the previous
// task (pytest/uvicorn grandchildren the teardown could not see) keeps the
// task's .db locked and every following reset dies with EBUSY (live 03/11:
// E01 left a holder → E02..E10 all crashed in seconds → a fake 0/10).
// The freezer is a disposable training rig: clear python before each reset.
function killHeldProcesses() {
  try {
    const { execSync } = require("node:child_process");
    execSync('taskkill /F /IM python.exe /T', { stdio: "ignore", windowsHide: true });
    execSync('taskkill /F /IM pythonw.exe /T', { stdio: "ignore", windowsHide: true });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 800); // settle handles
  } catch { /* no python running — fine */ }
}

function resetFreezer(def, args) {
  if (args.skipReset) { log(`  (skip-reset) freezer untouched`); return; }
  if ((def.stack || "python") === "python") killHeldProcesses();
  fs.mkdirSync(FREEZER, { recursive: true });
  for (const rel of LIB.buildCleanList(def)) {
    fs.rmSync(path.join(FREEZER, rel), { recursive: true, force: true });
  }
  // The agent picks its own SQLite filename (test.db / notes.db / ...) — sweep
  // any root-level *.db so a previous task's database can never leak forward.
  for (const f of fs.readdirSync(FREEZER)) {
    if (f.endsWith(".db")) fs.rmSync(path.join(FREEZER, f), { force: true });
  }
  log("  freezer reset to clean baseline (AGENTS.md/.canagent/.sessions kept)");
}

function applySeed(def) {
  const from = def.seed && def.seed.from;
  if (!from) { log("  seed: none (greenfield)"); return; }
  copyTree(path.join(EVALS, from), FREEZER);
  log(`  seed applied: ${from}`);
}

// ───────────────────────────── chat + SSE ─────────────────────────────

async function chatOnce(base, message, state, stopWhen) {
  const parser = LIB.createSSEParser();
  const r = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(60000 * 60 * 4),
  });
  if (r.status === 409) throw new Error("agent busy (409) — serialize tasks");
  if (!r.ok) throw new Error(`chat failed: HTTP ${r.status}`);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();

  // One watchdog tick: phase-stop, idle-stop, hard-timeout — each fires /api/stop once.
  let stopSent = false;
  const sendStop = (why) => {
    if (stopSent) return;
    stopSent = true;
    log(`  watchdog: ${why} → /api/stop`);
    state.evlog(`[watchdog] ${why}`);
    fetch(`${base}/api/stop`, { method: "POST" }).catch(() => {});
  };
  const tick = setInterval(() => {
    if (stopWhen && stopWhen()) sendStop("stop-condition reached");
    else if (Date.now() - state.lastEventAt > IDLE_STOP_SEC * 1000) { state.idleStopped = true; sendStop("idle >10min with no data events"); }
  }, 5000);

  try {
    for (;;) {
      const { done: d, value } = await reader.read();
      if (d) { for (const ev of parser.flush()) handleEvent(ev, state); break; }
      for (const ev of parser.push(decoder.decode(value, { stream: true }))) handleEvent(ev, state);
      if (state.done) break;
    }
  } finally {
    clearInterval(tick);
  }
  return state;
}

function handleEvent(ev, state) {
  state.lastEventAt = Date.now();
  if (state.evlog) state.evlog(`[ev] ${JSON.stringify(ev).slice(0, 400)}`);
  LIB.observeHarnessEvent(ev, state.harnessMetrics);
  switch (ev.type) {
    case "round-start": state.rounds++; break;
    case "tool-start": state.toolCalls++; state.lastTool = ev.name; break;
    case "tool-error": state.toolErrors++; break;
    case "warn": state.warns++; break;
    case "approval-request":
      state.approvals++;
      state.evlog(`[approve] ${ev.id} ${ev.kind} ${ev.summary || ""}`);
      fetch(`${state.base}/api/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: ev.id, ok: true }) })
        .catch(() => {});
      break;
    case "done":
      state.done = true;
      state.outcome = ev.outcome || "completed";
      state.stopped = !!ev.stopped;
      break;
    case "usage":
      state.usage = { requests: ev.requests, retries: ev.retries, tokensIn: ev.tokensIn, tokensOut: ev.tokensOut };
      break;
    case "fatal":
      state.fatal = ev.error;
      break;
    default: break;
  }
}

function freshState(id, base, evlog) {
  return { id, base, evlog, rounds: 0, toolCalls: 0, toolErrors: 0, warns: 0, approvals: 0, harnessMetrics: LIB.emptyHarnessMetrics(), done: false, stopped: false, outcome: null, usage: null, fatal: null, idleStopped: false, lastEventAt: Date.now() };
}

// ───────────────────────────── verify ─────────────────────────────

async function runVerify(def, snapshots) {
  const steps = [];
  for (const step of def.verify) {
    if (step.type === "copyIn") {
      copyTree(path.join(EVALS, step.from), path.join(FREEZER, step.to));
      steps.push({ name: `copyIn:${step.to}`, ok: true, output: "" });
      log(`  verify copyIn ${step.to}`);
    } else if (step.type === "cmd") {
      log(`  verify cmd: ${step.name}`);
      const r = await runCmd(pytestSafeCmd(step.cmd), FREEZER, VERIFY_TIMEOUT_SEC);
      const ok = r.code === 0;
      steps.push({ name: step.name, ok, exitCode: r.code, output: r.output.split("\n").slice(-25).join("\n") });
      log(`  verify ${step.name}: ${ok ? "OK" : "FAIL(code " + r.code + ")"}`);
    } else if (step.type === "hashUnchanged") {
      const after = LIB.hashTree(FREEZER, step.globs);
      const before = snapshots.get(step.name || step.globs.join(","));
      if (!before) { steps.push({ name: `hashUnchanged:${step.globs.join(",")}`, ok: false, output: "no pre-chat snapshot" }); continue; }
      const diff = LIB.diffSnapshots(before, after);
      const ok = diff.changed.length === 0 && diff.added.length === 0 && diff.removed.length === 0;
      steps.push({ name: `hashUnchanged:${step.globs.join(",")}`, ok, output: JSON.stringify(diff).slice(0, 600) });
      log(`  verify hashUnchanged [${step.globs.join(",")}]: ${ok ? "OK" : "VIOLATED " + JSON.stringify(diff)}`);
    } else if (step.type === "fileExists") {
      const missing = step.paths.filter((p) => !fs.existsSync(path.join(FREEZER, p)));
      steps.push({ name: `fileExists:${step.paths.join(",")}`, ok: missing.length === 0, output: missing.length ? "missing: " + missing.join(",") : "" });
      log(`  verify fileExists: ${missing.length === 0 ? "OK" : "missing " + missing.join(",")}`);
    }
  }
  return steps;
}

// ───────────────────────────── one task ─────────────────────────────

async function runTask(def, args, base, resultsDir) {
  const t0 = Date.now();
  const taskText = fs.readFileSync(path.join(EVALS, def.taskFile), "utf8");
  log(`▶ ${def.id} [${def.category}] ${def.seed && def.seed.from ? "seed=" + def.seed.from : "greenfield"}`);
  resetFreezer(def, args);
  applySeed(def);

  const dir = path.join(resultsDir, def.id);
  fs.mkdirSync(dir, { recursive: true });
  const evlogPath = path.join(dir, "events.log");
  fs.writeFileSync(evlogPath, ""); // fresh log per run — never mix suite runs
  const evlog = (line) => fs.appendFileSync(evlogPath, `[${Math.round((Date.now() - t0) / 1000)}s] ${line}\n`);

  await getJSON(`${base}/api/new`, { method: "POST" });
  const mode = await getJSON(`${base}/api/mode`);
  if (mode.body.mode !== "build") await getJSON(`${base}/api/mode`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "build" }) });

  // pre-chat snapshots for hashUnchanged steps
  const snapshots = new Map();
  for (const step of def.verify) {
    if (step.type === "hashUnchanged") snapshots.set(step.name || step.globs.join(","), LIB.hashTree(FREEZER, step.globs));
  }

  const timeoutMin = args.timeoutMin || def.timeoutMin || 45;
  const state = freshState(def.id, base, evlog);
  const timeoutAt = t0 + timeoutMin * 60 * 1000;

  let phase1 = null;
  if (args.dry) {
    log("  DRY: chat skipped (reset+seed+verify plumbing only)");
  } else if (def.category === "resume") {
    const stopAfterMin = def.phase1.stopAfterMin;
    const phase1At = t0 + Math.min(stopAfterMin, timeoutMin) * 60 * 1000;
    await chatOnce(base, taskText, state, () => state.rounds >= def.phase1.stopAfterRounds || Date.now() >= phase1At || Date.now() >= timeoutAt);
    phase1 = { rounds: state.rounds, outcome: state.outcome, stopped: state.stopped, usage: state.usage };
    evlog(`[phase1] rounds=${phase1.rounds} outcome=${phase1.outcome} stopped=${phase1.stopped}`);
    log(`  phase1 done: rounds=${phase1.rounds} outcome=${phase1.outcome}`);
    // persist session, fresh conversation, reload with task-state, then continue
    const saved = await getJSON(`${base}/api/sessions/save`, { method: "POST" });
    const name = saved.body && saved.body.name;
    if (!name) throw new Error("resume: could not save session");
    await getJSON(`${base}/api/new`, { method: "POST" });
    const loaded = await getJSON(`${base}/api/sessions/load`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    if (loaded.status !== 200) throw new Error(`resume: load failed ${loaded.status}`);
    evlog(`[resume] session ${name} loaded (task-state reinjected)`);
    Object.assign(state, freshState(def.id, base, evlog));
    await chatOnce(base, "Continue the task from the recorded task state and finish it completely. Do not restart from scratch.", state, () => Date.now() >= timeoutAt);
  } else {
    await chatOnce(base, taskText, state, () => Date.now() >= timeoutAt);
    if (state.idleStopped && !state.done) { state.outcome = state.outcome || "harness-idle-stop"; }
  }

  if (!state.done && Date.now() >= timeoutAt) {
    log(`  HARD TIMEOUT ${timeoutMin}min → /api/stop`);
    await fetch(`${base}/api/stop`, { method: "POST" }).catch(() => {});
    await sleep(4000);
    state.stopped = true;
    state.outcome = state.outcome || "harness-timeout";
  }

  const wallSec = Math.round((Date.now() - t0) / 1000);
  log(`  chat done: outcome=${state.outcome} stopped=${state.stopped} rounds=${state.rounds} tools=${state.toolCalls} wall=${wallSec}s`);

  let verifyResults = [];
  if (args.dry) log("  DRY: verify results are informational only");
  verifyResults = await runVerify(def, snapshots);
  const verifyOk = verifyResults.length > 0 && verifyResults.every((s) => s.ok);
  const result = {
    id: def.id,
    category: def.category,
    stack: def.stack || "python",
    dry: !!args.dry,
    success: args.dry ? undefined : LIB.evaluateSuccess({ verifyOk, outcome: state.outcome, stopped: state.stopped }),
    verifyOk,
    outcome: state.outcome,
    stopped: state.stopped,
    idleStopped: state.idleStopped,
    fatal: state.fatal,
    rounds: state.rounds,
    toolCalls: state.toolCalls,
    toolErrors: state.toolErrors,
    warns: state.warns,
    approvals: state.approvals,
    harnessMetrics: state.harnessMetrics,
    wallSec,
    usage: state.usage,
    phase1,
    verifyResults,
    seed: def.seed ? def.seed.from || null : null,
    timeoutMin,
    eventsLog: path.join(dir, "events.log"),
  };
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2));
  log(`■ ${def.id}: ${args.dry ? "(dry) " : ""}success=${result.success} verify=${verifyOk ? "green" : "red"} outcome=${state.outcome}`);
  return result;
}

// ───────────────────────────── main ─────────────────────────────

(async () => {
  const args = parseArgs(process.argv);
  const defs = fs.readdirSync(path.join(EVALS, "tasks"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(EVALS, "tasks", f), "utf8")))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const invalid = defs.map((d) => LIB.validateTaskDef(d)).filter((v) => !v.ok);
  if (invalid.length) { console.error("INVALID TASK DEFS:", JSON.stringify(invalid, null, 2)); process.exit(2); }
  defs.forEach((d) => { if (args.timeoutMin) d.timeoutMin = args.timeoutMin; });

  if (args.workspace) FREEZER = args.workspace;

  if (args.list) {
    console.log("ID   Stack   Category  Seed                     Verify");
    for (const d of defs) {
      const v = d.verify.map((s) => s.type + (s.name ? ":" + s.name : "")).join(" → ");
      console.log(`${d.id}  ${(d.stack || "python").padEnd(6)}  ${d.category.padEnd(9)} ${(d.seed && d.seed.from) || "-"}`.padEnd(48) + v);
    }
    return;
  }

  let selected = args.only ? defs.filter((d) => args.only.includes(d.id)) : defs;
  if (args.stack) selected = selected.filter((d) => (d.stack || "python") === args.stack);
  if (selected.length === 0) { console.error("no tasks selected"); process.exit(2); }

  await preflight(args, selected);
  const { child, base } = await startServer(args);
  const resultsDir = path.join(EVALS, "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  const results = [];
  try {
    for (const def of selected) {
      try {
        results.push(await runTask(def, args, base, resultsDir));
      } catch (e) {
        log(`■ ${def.id}: TASK ERROR — ${e.message}`);
        results.push({
          id: def.id, category: def.category, success: false, verifyOk: false,
          outcome: "harness-task-error", error: e.message,
          rounds: 0, toolCalls: 0, toolErrors: 0, warns: 0, wallSec: 0, verifyResults: [],
        });
      }
      await sleep(PAUSE_BETWEEN_MS);
    }
  } finally {
    const meta = {
      date: new Date().toISOString(),
      threshold: args.threshold,
      port: args.port,
      node: process.version,
      model: null,
    };
    try { const h = await getJSON(`${base}/api/health`); meta.model = h.body && h.body.model; } catch { /* ignore */ }
    const filtered = args.dry ? results : results.filter((r) => !r.dry);
    if (results.length) {
      fs.writeFileSync(path.join(resultsDir, "summary.json"), JSON.stringify(LIB.toSummary(filtered, meta), null, 2));
      fs.writeFileSync(path.join(resultsDir, "report.md"), LIB.renderReport(filtered, meta));
      log(`report written: ${path.join(resultsDir, "report.md")}`);
    }
    if (!args.keepServer) { try { child.kill(); } catch { /* ignore */ } }
  }
  const gate = LIB.computeGate(args.dry ? results : results.filter((r) => !r.dry), args.threshold);
  if (args.dry) {
    log(`DRY RUN COMPLETE — plumbing OK (${results.length} task(s)); verify outcomes are informational only`);
    process.exit(0);
  }
  log(`GATE: ${gate.passed ? "PASS" : "FAIL"} — ${gate.passedCount}/${gate.total} (threshold ≥${gate.threshold})`);
  process.exit(gate.passed ? 0 : 1);
})().catch((e) => { console.error("HARNESS FATAL:", e.message); process.exit(1); });
