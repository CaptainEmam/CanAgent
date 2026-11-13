/* ROADMAP 2.2 — telemetry recorder: skip streaming noise, truncate bulky args,
 * honest turn-end summary, safe names, list/read on temp dirs. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const T = require("../dist/server/telemetry.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-tel-"));

(() => {
  // (a) filtering + counters + truncation + turn-end
  const t0 = new Date(Date.now() - 5000); // past: wallMs must be positive
  const rec = T.createTurnRecorder(cwd, "build the thing", t0);
  for (const ev of [
    { type: "start" },
    { type: "thinking-delta", text: "x" },
    { type: "assistant-delta", text: "y" },
    { type: "assistant-message", text: "z" },
    { type: "round-start" },
    { type: "round-start" },
    { type: "tool-start", name: "write", args: { path: "src/very/deep/module.py", content: "C".repeat(5000) } },
    { type: "tool-status", id: "t1", msg: "writing" },
    { type: "tool-done", id: "t1" },
    { type: "round-start" },
    { type: "tool-start", name: "bash", args: { command: "pytest -q" } },
    { type: "tool-error", id: "t2", error: "boom" },
    { type: "warn", msg: "identical call skipped" },
    { type: "done", stopped: false, outcome: "completed" },
    { type: "usage", requests: 3, retries: 0, tokensIn: 100, tokensOut: 50 },
  ]) rec.record(ev);
  const sum = rec.endTurn("auto-2026-11-01.json");
  assert(sum.rounds === 3 && sum.tools === 2 && sum.errors === 1 && sum.warns === 1, "counters: rounds/tools/errors/warns");
  assert(sum.outcome === "completed" && sum.stopped === false, "summary: outcome + stopped captured from done");
  assert(sum.session === "auto-2026-11-01.json" && typeof sum.wallMs === "number" && sum.wallMs >= 0, "summary: session + wallMs");
  assert(sum.file.startsWith("turn-") && sum.file.endsWith(".jsonl"), "summary: turn-*.jsonl naming");

  const lines = fs.readFileSync(path.join(T.telemetryDir(cwd), sum.file), "utf8").split("\n").filter((l) => l.trim());
  const parsed = lines.map((l) => JSON.parse(l));
  assert(parsed[0].type === "turn-meta" && parsed[0].task === "build the thing", "meta line first with task");
  assert(parsed[parsed.length - 1].type === "turn-end" && parsed[parsed.length - 1].rounds === 3, "turn-end last");
  assert(!parsed.some((p) => ["start", "final", "thinking-delta", "assistant-delta", "assistant-message"].includes(p.type)), "streaming artifacts skipped");
  const ts = parsed.find((p) => p.type === "tool-start" && p.name === "write");
  // ITEM (bench 0): per-field truncation — bulk fields capped, path COMPLETE
  assert(typeof ts.args === "object" && !Array.isArray(ts.args), "tool-start args stay STRUCTURED (per-field truncation)");
  assert(ts.args.path === "src/very/deep/module.py", "tool-start args: path is NEVER truncated (full, even next to a huge content)");
  assert(typeof ts.args.content === "string" && ts.args.content.length <= 400, "tool-start args: bulk content capped at 400 chars");
  assert(ts.argsTruncated === true, "tool-start args: truncation flagged");
  const tb = parsed.find((p) => p.type === "tool-start" && p.name === "bash");
  assert(tb.argsTruncated === undefined && JSON.stringify(tb.args).includes("pytest"), "small args untouched");
  assert(parsed.every((p) => typeof p.ts === "number"), "every line carries ts offset");

  // (b) record after endTurn is a no-op
  rec.record({ type: "warn", msg: "late" });
  const lines2 = fs.readFileSync(path.join(T.telemetryDir(cwd), sum.file), "utf8").trim().split("\n");
  assert(lines2.length === lines.filter((l) => l.trim()).length, "record after endTurn ignored");

  // (c) safe names
  assert(T.safeTurnName("turn-2026-11-01T10-00-00-000Z.jsonl") === true, "safeTurnName: accepts real name");
  assert(T.safeTurnName("../sessions/auto-x.json") === false && T.safeTurnName("auto-x.jsonl") === false && T.safeTurnName("turn-x.json.bak") === false, "safeTurnName: rejects traversal/foreign shapes");

  // (d) listTurns: newest first, incomplete detected, readTurn parses
  const t1 = new Date(Date.now() + 5000);
  const rec2 = T.createTurnRecorder(cwd, "second", t1);
  rec2.record({ type: "round-start" });
  rec2.endTurn(null); // crash-less turn without done → outcome null
  const list = T.listTurns(cwd);
  assert(list.length === 2 && list[0].file === rec2.file, "listTurns: newest first");
  // turn closed without any done event = the agent loop never completed → "incomplete"
  assert(list[0].outcome === "incomplete" && list[1].outcome === "completed", "listTurns: outcomes preserved (no-done → incomplete)");
  const evs = T.readTurn(cwd, list[1].file);
  assert(evs.length === parsed.length && evs[0].type === "turn-meta", "readTurn: full parse of recorded turn");
  assert(T.readTurn(cwd, "../escape.jsonl").length === 0, "readTurn: traversal rejected → []");
  assert(T.readTurn(cwd, "missing.jsonl").length === 0, "readTurn: missing file → []");

  // (e) secret redaction in sanitizeEvent
  const sanitized = T.sanitizeEvent({
    type: "tool-start",
    name: "write",
    args: { apiKey: "sk-proj-1234567890abcdefghijklmnop", auth: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" },
  });
  const sJson = JSON.stringify(sanitized.args);
  assert(!sJson.includes("sk-proj-1234567890") && sJson.includes("[REDACTED]"), "sanitizeEvent: redacts API keys and Bearer tokens");
})();

fs.rmSync(cwd, { recursive: true, force: true });
console.log(fail === 0 ? `\nTELEMETRY TESTS: ${pass} PASS / 0 FAIL` : `\nTELEMETRY TESTS: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
