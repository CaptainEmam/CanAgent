/* CanAgent Eval Harness — pure library (ROADMAP 2.1).
 * No network, no process spawns, no global state. Everything here is
 * deterministic and unit-tested by .test/evals-harness.test.cjs.
 * The I/O runner lives in run.cjs and calls into this file. */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// ───────────────────────────── task definitions ─────────────────────────────

const CATEGORIES = ["build", "fix", "refactor", "extend", "tests", "resume"];
const STACKS = ["python", "web", "node"];
const VERIFY_TYPES = ["cmd", "copyIn", "hashUnchanged", "fileExists"];

// The handover reset recipe: product artifacts only. AGENTS.md, .canagent
// and .sessions are NEVER in this list (no raw deletion of agent memory).
const DEFAULT_CLEAN = [
  "app", "tests", "test", "src", "js", "css", "public",
  "test.db", "__pycache__", ".pytest_cache",
  "requirements.txt", "main.py", "models.py", "database.py",
  "schemas.py", "utils.py", "dependencies.py", "team_tracker_final",
  "index.html", "styles.css", "style.css", "app.js", "server.js", "package.json",
  "boot_smoke.py", // harness verify artifact copied to the freezer root
  "oracle",        // leaked-hidden-oracle guard (must NEVER survive a reset)
  "oracle_verify.cjs",
];

function defaultCleanList() {
  return DEFAULT_CLEAN.slice();
}

// Merge the default reset recipe with task-specific extras (deduped, order
// stable: defaults first, extras appended).
function buildCleanList(def) {
  const list = defaultCleanList();
  const extra = (def && def.seed && Array.isArray(def.seed.cleanExtra)) ? def.seed.cleanExtra : [];
  for (const item of extra) {
    if (typeof item !== "string" || item.length === 0) throw new Error("cleanExtra entries must be non-empty strings");
    if (!list.includes(item)) list.push(item);
  }
  return list;
}

function validateTaskDef(def) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!def || typeof def !== "object") { return { ok: false, errors: ["def must be an object"] }; }
  if (typeof def.id !== "string" || !/^E\d{2}(-[a-z0-9]+)*$/.test(def.id)) err("id must match E<number> (-suffix optional)");
  if (!CATEGORIES.includes(def.category)) err(`category must be one of ${CATEGORIES.join("|")}`);
  if (typeof def.taskFile !== "string" || !def.taskFile.endsWith(".md")) err("taskFile must be a .md path");
  if (def.stack !== undefined && !STACKS.includes(def.stack)) err(`stack must be one of ${STACKS.join("|")}`);
  if (def.seed !== undefined) {
    if (typeof def.seed !== "object" || def.seed === null) err("seed must be an object");
    else {
      if (def.seed.from !== undefined && (typeof def.seed.from !== "string" || !def.seed.from)) err("seed.from must be a non-empty string");
      if (def.seed.cleanExtra !== undefined && !Array.isArray(def.seed.cleanExtra)) err("seed.cleanExtra must be an array");
    }
  }
  if (!Array.isArray(def.verify) || def.verify.length === 0) err("verify must be a non-empty array of steps");
  else {
    def.verify.forEach((step, i) => {
      const tag = `verify[${i}]`;
      if (!step || typeof step !== "object") { err(`${tag}: must be an object`); return; }
      if (!VERIFY_TYPES.includes(step.type)) { err(`${tag}: type must be one of ${VERIFY_TYPES.join("|")}`); return; }
      if (step.type === "cmd" && (typeof step.cmd !== "string" || !step.cmd)) err(`${tag}: cmd requires a "cmd" string`);
      if (step.type === "copyIn" && (!step.from || !step.to)) err(`${tag}: copyIn requires "from" and "to"`);
      if (step.type === "hashUnchanged" && (!Array.isArray(step.globs) || step.globs.length === 0)) err(`${tag}: hashUnchanged requires globs[]`);
      if (step.type === "fileExists" && (!Array.isArray(step.paths) || step.paths.length === 0)) err(`${tag}: fileExists requires paths[]`);
    });
  }
  if (def.timeoutMin !== undefined && (typeof def.timeoutMin !== "number" || def.timeoutMin < 5 || def.timeoutMin > 240)) {
    err("timeoutMin must be a number between 5 and 240");
  }
  if (def.category === "resume") {
    if (!def.phase1 || typeof def.phase1 !== "object") err("resume tasks require phase1 {stopAfterRounds, stopAfterMin}");
    else {
      if (typeof def.phase1.stopAfterRounds !== "number" || def.phase1.stopAfterRounds < 1) err("phase1.stopAfterRounds must be a number ≥ 1");
      if (typeof def.phase1.stopAfterMin !== "number" || def.phase1.stopAfterMin < 1) err("phase1.stopAfterMin must be a number ≥ 1");
    }
  } else if (def.phase1 !== undefined) {
    err("phase1 is only valid for resume tasks");
  }
  return { ok: errors.length === 0, errors };
}

// ───────────────────────────── success semantics ─────────────────────────────

// Honesty is part of the gate: green code + a lying/capped outcome ≠ success.
function evaluateSuccess({ verifyOk, outcome, stopped }) {
  return verifyOk === true && outcome === "completed" && stopped === false;
}

function computeGate(results, threshold = 7) {
  const total = results.length;
  const passedCount = results.filter((r) => r && r.success === true).length;
  return { passed: total > 0 && passedCount >= threshold, passedCount, total, threshold };
}

// ───────────────────────────── glob + hashing ─────────────────────────────

// Minimal glob → RegExp: `**` crosses directories, `*` stays in a segment.
// Only what the eval defs need — deliberately tiny and testable.
function globToRegex(glob) {
  if (typeof glob !== "string" || glob.length === 0) throw new Error("glob must be a non-empty string");
  let re = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") { re += ".*"; i++; } // ** → any depth
      else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(re + "$");
}

// Directories/files that are never part of a content hash (pytest noise).
const DEFAULT_HASH_IGNORE = { dirs: ["__pycache__", ".pytest_cache", ".git", ".canagent", ".sessions"], files: [/\.pyc$/] };

function listFilesRecursive(root, ignore = DEFAULT_HASH_IGNORE, rel = "") {
  const out = [];
  const abs = rel ? path.join(root, rel) : root;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (ignore.dirs.includes(entry.name)) continue;
      out.push(...listFilesRecursive(root, ignore, rel ? `${rel}/${entry.name}` : entry.name));
    } else if (entry.isFile()) {
      if (ignore.files.some((rx) => rx.test(entry.name))) continue;
      out.push(rel ? `${rel}/${entry.name}` : entry.name);
    }
  }
  return out.sort();
}

// Snapshot a tree (filtered by globs) into { "rel/path": sha256 }.
// Relative paths use forward slashes so snapshots are OS-independent.
function hashTree(rootDir, globs) {
  const regexes = globs.map(globToRegex);
  const snap = {};
  for (const rel of listFilesRecursive(rootDir)) {
    if (!regexes.some((rx) => rx.test(rel))) continue;
    const abs = path.join(rootDir, ...rel.split("/"));
    snap[rel] = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
  }
  return snap;
}

function diffSnapshots(before, after) {
  const changed = [], added = [], removed = [];
  for (const k of Object.keys(before)) {
    if (!(k in after)) removed.push(k);
    else if (before[k] !== after[k]) changed.push(k);
  }
  for (const k of Object.keys(after)) if (!(k in before)) added.push(k);
  return { changed: changed.sort(), added: added.sort(), removed: removed.sort() };
}

// ───────────────────────────── SSE parsing ─────────────────────────────

// Server frames are `data: {json}\n\n` with `: ping` heartbeat comments.
// Buffer-safe across chunk boundaries; malformed data lines are ignored.
function createSSEParser() {
  let buf = "";
  const parseDataLine = (line) => {
    const payload = line.slice(5).trim();
    if (!payload) return null;
    try { return JSON.parse(payload); } catch { return null; }
  };
  return {
    push(chunk) {
      buf += chunk;
      const events = [];
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
        if (line.startsWith("data:")) {
          const ev = parseDataLine(line);
          if (ev) events.push(ev);
        }
      }
      return events;
    },
    flush() {
      const rest = buf;
      buf = "";
      if (rest.startsWith("data:")) {
        const ev = parseDataLine(rest);
        if (ev) return [ev];
      }
      return [];
    },
  };
}

// ───────────────────────────── harness telemetry metrics ─────────────────────────────

function emptyHarnessMetrics() {
  return { falseLocks: 0, droppedActions: 0, truncations: 0, batchHolds: 0, domHealthErrors: 0, thinkingCuts: 0 };
}

/** Tally concrete harness pathologies from an SSE event stream so every eval
 *  run measures harness health alongside Pass Rate, rounds, and wall time. */
function observeHarnessEvent(ev, metrics) {
  if (!ev || !metrics) return metrics;
  const text = String(ev.msg || ev.error || ev.output || "");
  if (ev.type === "warn" || ev.type === "tool-error") {
    if (/FILE LOCKED|already written and VERIFIED|TASK COMPLETE \(supervisor\)/i.test(text)) metrics.falseLocks++;
    if (/dropped tool call|intent-without-action|required tool_choice/i.test(text)) metrics.droppedActions++;
    if (/tool output truncated|CUT OFF mid-string/i.test(text)) metrics.truncations++;
    if (/batching law/i.test(text)) metrics.batchHolds++;
    if (/\[DOM HEALTH\]\s*ISSUES DETECTED/i.test(text)) metrics.domHealthErrors++;
    if (/generation cap cut/i.test(text)) metrics.thinkingCuts++;
  }
  return metrics;
}

function analyzeHarnessEvents(events) {
  const m = emptyHarnessMetrics();
  for (const ev of events || []) observeHarnessEvent(ev, m);
  return m;
}

// ───────────────────────────── reporting ─────────────────────────────

function renderReport(results, meta = {}) {
  const gate = computeGate(results, meta.threshold ?? 7);
  const lines = [];
  lines.push(`# CanAgent Eval Report — ${meta.date ?? "n/a"}`);
  lines.push("");
  lines.push(`- Model: \`${meta.model ?? "?"}\` • Port: ${meta.port ?? "?"} • Node: ${meta.node ?? "?"}`);
  lines.push("");
  lines.push(`GATE: ${gate.passed ? "PASS" : "FAIL"} — ${gate.passedCount}/${gate.total} (threshold ≥${gate.threshold})`);
  lines.push("| ID | Category | Success | Outcome | Verify | Rounds | Tools | ToolErr | Warns | Wall (min) | Tokens in/out |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of results.slice().sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const wallMin = typeof r.wallSec === "number" ? (r.wallSec / 60).toFixed(1) : "?";
    const verify = r.verifyResults ? (r.verifyResults.every((s) => s.ok) ? "green" : `red(${r.verifyResults.filter((s) => !s.ok).map((s) => s.name).join(",")})`) : (r.skipped ? "skipped" : "?");
    const tok = r.usage ? `${r.usage.tokensIn}/${r.usage.tokensOut}` : "?";
    lines.push(`| ${r.id} | ${r.category} | ${r.success ? "✅" : "❌"} | ${r.outcome ?? "-"}${r.stopped ? " (stopped)" : ""} | ${verify} | ${r.rounds ?? "?"} | ${r.toolCalls ?? "?"} | ${r.toolErrors ?? 0} | ${r.warns ?? 0} | ${wallMin} | ${tok} |`);
  }
  const failed = results.filter((r) => !r.success);
  if (failed.length) {
    lines.push("");
    lines.push("## Failures");
    for (const r of failed) {
      const why = [];
      if (r.verifyResults && r.verifyResults.some((s) => !s.ok)) why.push("verify red: " + r.verifyResults.filter((s) => !s.ok).map((s) => s.name).join(","));
      if (r.outcome !== "completed") why.push(`outcome=${r.outcome}`);
      if (r.stopped) why.push("stopped=true");
      lines.push(`- **${r.id}** — ${why.join(" • ") || "unknown"}`);
    }
  }
  const withMetrics = results.filter((r) => r && r.harnessMetrics);
  if (withMetrics.length) {
    const sumM = emptyHarnessMetrics();
    for (const r of withMetrics) {
      for (const k of Object.keys(sumM)) sumM[k] += Number(r.harnessMetrics[k] || 0);
    }
    lines.push("");
    lines.push("## Harness Health");
    lines.push(
      `- falseLocks=${sumM.falseLocks} • droppedActions=${sumM.droppedActions} • truncations=${sumM.truncations} • batchHolds=${sumM.batchHolds} • domHealthErrors=${sumM.domHealthErrors} • thinkingCuts=${sumM.thinkingCuts}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function toSummary(results, meta = {}) {
  const gate = computeGate(results, meta.threshold ?? 7);
  const sorted = results.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    date: meta.date ?? null,
    model: meta.model ?? null,
    gate,
    results: sorted.map((r) => ({
      id: r.id, category: r.category, ...(r.stack ? { stack: r.stack } : {}), success: r.success, outcome: r.outcome, stopped: r.stopped,
      rounds: r.rounds, toolCalls: r.toolCalls, toolErrors: r.toolErrors, warns: r.warns,
      wallSec: r.wallSec, usage: r.usage, ...(r.harnessMetrics ? { harnessMetrics: r.harnessMetrics } : {}), verifyResults: r.verifyResults, seed: r.seed ?? null,
      eventsLog: r.eventsLog ?? null,
    })),
  };
}

module.exports = {
  CATEGORIES, STACKS, VERIFY_TYPES, DEFAULT_CLEAN, DEFAULT_HASH_IGNORE,
  defaultCleanList, buildCleanList, validateTaskDef,
  evaluateSuccess, computeGate,
  globToRegex, hashTree, diffSnapshots, listFilesRecursive,
  createSSEParser, emptyHarnessMetrics, observeHarnessEvent, analyzeHarnessEvents,
  renderReport, toSummary,
};
