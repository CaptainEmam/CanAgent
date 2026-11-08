/* ROADMAP 2.1 — Eval Harness pure library.
 * Covers: globs, tree hashing/diff, task-def validation, clean-list merge,
 * SSE frame parser, success semantics, gate math, report rendering. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const LIB = require("./evals/harness-lib.cjs");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  // ── globs ──────────────────────────────────────────────────────────────
  const appAll = LIB.globToRegex("app/**");
  assert(appAll.test("app/main.py") && appAll.test("app/sub/deep/x.py"), "glob: app/** matches any depth");
  assert(!appAll.test("application.py") && !appAll.test("app"), "glob: app/** does not over-match");
  const topPy = LIB.globToRegex("tests/*.py");
  assert(topPy.test("tests/test_api.py") && !topPy.test("tests/sub/x.py"), "glob: tests/*.py stays in segment");
  const exact = LIB.globToRegex("AGENTS.md");
  assert(exact.test("AGENTS.md") && !exact.test("xAGENTS.md"), "glob: exact file name anchors");
  assert(!LIB.globToRegex("file.js").test("fileXjs"), "glob: dots are escaped");

  // ── hashing + diff (temp tree) ─────────────────────────────────────────
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-eval-"));
  fs.mkdirSync(path.join(tmp, "sub"));
  fs.mkdirSync(path.join(tmp, "__pycache__"));
  fs.writeFileSync(path.join(tmp, "a.txt"), "one");
  fs.writeFileSync(path.join(tmp, "sub", "b.txt"), "two");
  fs.writeFileSync(path.join(tmp, "__pycache__", "x.pyc"), "noise");
  fs.writeFileSync(path.join(tmp, "cache.pyc"), "noise");
  const snap = LIB.hashTree(tmp, ["**"]);
  assert(snap["a.txt"] && snap["sub/b.txt"], "hashTree: hashes nested files (forward slashes)");
  assert(!snap["__pycache__/x.pyc"] && !snap["cache.pyc"], "hashTree: ignores __pycache__ and *.pyc");

  const before = LIB.hashTree(tmp, ["**"]);
  fs.writeFileSync(path.join(tmp, "a.txt"), "one CHANGED");
  fs.writeFileSync(path.join(tmp, "new.txt"), "added");
  fs.unlinkSync(path.join(tmp, "sub", "b.txt"));
  const diff = LIB.diffSnapshots(before, LIB.hashTree(tmp, ["**"]));
  assert(diff.changed.includes("a.txt"), "diff: modification detected");
  assert(diff.added.includes("new.txt"), "diff: addition detected");
  assert(diff.removed.includes("sub/b.txt"), "diff: deletion detected");

  // ── task-def validation ────────────────────────────────────────────────
  const good = {
    id: "E01", category: "build", taskFile: "tasks/E01.md",
    verify: [{ type: "cmd", name: "pytest", cmd: "python -m pytest -q" }],
  };
  assert(LIB.validateTaskDef(good).ok, "validate: minimal build def passes");
  const bad1 = LIB.validateTaskDef({ ...good, id: "X99" });
  assert(!bad1.ok && bad1.errors.some((e) => e.includes("id")), "validate: bad id rejected");
  const bad2 = LIB.validateTaskDef({ ...good, category: "deploy" });
  assert(!bad2.ok && bad2.errors.some((e) => e.includes("category")), "validate: bad category rejected");
  const bad3 = LIB.validateTaskDef({ ...good, verify: [{ type: "curl" }] });
  assert(!bad3.ok && bad3.errors.some((e) => e.includes("type")), "validate: unknown verify type rejected");
  const bad4 = LIB.validateTaskDef({ ...good, verify: [{ type: "cmd", name: "x" }] });
  assert(!bad4.ok && bad4.errors.some((e) => e.includes("cmd")), "validate: cmd step without cmd rejected");
  const bad5 = LIB.validateTaskDef({ ...good, timeoutMin: 3 });
  assert(!bad5.ok && bad5.errors.some((e) => e.includes("timeoutMin")), "validate: timeout below range rejected");
  const bad6 = LIB.validateTaskDef({ ...good, category: "resume" });
  assert(!bad6.ok && bad6.errors.some((e) => e.includes("phase1")), "validate: resume without phase1 rejected");
  const bad7 = LIB.validateTaskDef({ ...good, phase1: { stopAfterRounds: 6, stopAfterMin: 5 } });
  assert(!bad7.ok && bad7.errors.some((e) => e.includes("phase1")), "validate: phase1 on non-resume rejected");
  const goodResume = { ...good, category: "resume", phase1: { stopAfterRounds: 6, stopAfterMin: 6 } };
  assert(LIB.validateTaskDef(goodResume).ok, "validate: resume def with phase1 passes");

  // ── clean list ─────────────────────────────────────────────────────────
  const base = LIB.buildCleanList({});
  assert(base.length === LIB.DEFAULT_CLEAN.length && base.includes("app") && base.includes("test.db"), "clean: default recipe intact");
  assert(!base.includes("AGENTS.md") && !base.includes(".canagent") && !base.includes(".sessions"), "clean: agent memory NEVER in reset list");
  const merged = LIB.buildCleanList({ seed: { cleanExtra: ["extra_dir", "app"] } });
  assert(merged.includes("extra_dir") && merged.filter((x) => x === "app").length === 1, "clean: extras appended, deduped");
  let threw = false;
  try { LIB.buildCleanList({ seed: { cleanExtra: [""] } }); } catch { threw = true; }
  assert(threw, "clean: empty extra entry throws");

  // ── SSE parser ─────────────────────────────────────────────────────────
  const p1 = LIB.createSSEParser();
  const evs1 = p1.push('data: {"type":"start"}\n\ndata: {"type":"done"}\n\n');
  assert(evs1.length === 2 && evs1[0].type === "start" && evs1[1].type === "done", "sse: two full frames");
  const p2 = LIB.createSSEParser();
  const a = p2.push('data: {"type":"too');
  const b = p2.push('l-start"}\n\n');
  assert(a.length === 0 && b.length === 1 && b[0].type === "tool-start", "sse: frame split across chunks reassembles");
  const p3 = LIB.createSSEParser();
  const evs3 = p3.push(': ping\n\ndata: [garbage\n\ndata: {"type":"warn"}\r\n');
  assert(evs3.length === 1 && evs3[0].type === "warn", "sse: heartbeat + malformed ignored, CRLF handled");
  const p4 = LIB.createSSEParser();
  const evs4 = [...p4.push('data: {"type":"usage"}'), ...p4.flush()];
  assert(evs4.length === 1 && evs4[0].type === "usage", "sse: flush() emits trailing unterminated frame");

  // ── success semantics + gate ───────────────────────────────────────────
  assert(LIB.evaluateSuccess({ verifyOk: true, outcome: "completed", stopped: false }) === true, "success: all green");
  assert(!LIB.evaluateSuccess({ verifyOk: false, outcome: "completed", stopped: false }), "success: red verify fails even if outcome claims completed");
  assert(!LIB.evaluateSuccess({ verifyOk: true, outcome: "max-iterations", stopped: false }), "success: max-iterations is not success");
  assert(!LIB.evaluateSuccess({ verifyOk: true, outcome: "completed", stopped: true }), "success: stopped run is not success");
  const mk = (ok) => ({ success: !!ok });
  assert(LIB.computeGate([mk(1), mk(1), mk(1), mk(1), mk(1), mk(1), mk(1), mk(0), mk(0), mk(0)]).passed === true, "gate: 7/10 passes");
  assert(LIB.computeGate([mk(1), mk(1), mk(1), mk(1), mk(1), mk(1), mk(0), mk(0), mk(0), mk(0)]).passed === false, "gate: 6/10 fails");
  assert(LIB.computeGate([], 7).passed === false, "gate: empty results fail");

  // ── report rendering ───────────────────────────────────────────────────
  const results = [
    { id: "E02", category: "build", success: true, outcome: "completed", stopped: false, rounds: 8, toolCalls: 21, toolErrors: 0, warns: 1, wallSec: 540, usage: { tokensIn: 100, tokensOut: 50 }, verifyResults: [{ name: "pytest", ok: true }] },
    { id: "E01", category: "build", success: false, outcome: "max-iterations", stopped: false, rounds: 60, toolCalls: 90, toolErrors: 2, warns: 3, wallSec: 2700, usage: { tokensIn: 10, tokensOut: 5 }, verifyResults: [{ name: "pytest", ok: false }] },
  ];
  const rep1 = LIB.renderReport(results, { date: "2026-10-31", threshold: 7 });
  assert(rep1.includes("GATE: FAIL") && rep1.includes("1/2"), "report: gate banner reflects 1/2 (2 results)");
  assert(rep1.includes("| E02 |") && rep1.includes("| E01 |"), "report: rows sorted by id");
  assert(rep1.includes("## Failures") && rep1.includes("outcome=max-iterations"), "report: failure footnotes name the reason");
  assert(rep1.includes("| 9.0 |"), "report: wall converted to minutes");
  assert(LIB.renderReport(results, { date: "2026-10-31" }) === rep1, "report: deterministic render");
  const passSet = [results[0], { ...results[1], success: true, outcome: "completed", verifyResults: [{ name: "pytest", ok: true }] },
    ...Array.from({ length: 5 }, (_, i) => ({ id: `E1${i}`, category: "build", success: true, outcome: "completed", stopped: false, rounds: 3, toolCalls: 5, toolErrors: 0, warns: 0, wallSec: 120, usage: { tokensIn: 1, tokensOut: 1 }, verifyResults: [{ name: "pytest", ok: true }] }))];
  const repPass = LIB.renderReport(passSet, { date: "d", threshold: 7 });
  assert(repPass.includes("GATE: PASS") && !repPass.includes("## Failures"), "report: 7/7 pass gate, no failure section");

  const sum = LIB.toSummary(results, { date: "d" });
  assert(sum.gate.passedCount === 1 && sum.results.length === 2 && sum.results[0].id === "E01", "summary: gate + sorted result rows");

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail === 0 ? `\nEVAL-HARNESS TESTS: ${pass} PASS / 0 FAIL` : `\nEVAL-HARNESS TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
