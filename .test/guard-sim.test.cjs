/* guard-sim — Phase 0 characterization suite (RCA session 10/11 plan).
 * Simulates MULTI-GUARD interaction scenarios through the REAL run() loop
 * with a scripted provider — unit tests pin each guard in isolation; THIS
 * suite pins the EMERGENT behavior when guards co-fire (the 10/11 session
 * died on a guard-vs-guard contradiction no unit test could see).
 *
 * Scenarios:
 *  S1  the 10/11 resurrection: rewrite a diag script → re-run the SAME
 *      command must execute (R1 invalidation + R2 diagnostic cap)
 *  S2  churn redirect ×2 on one file → HARD FREEZE; edits refused; honest
 *      "unverified" outcome (never "completed" on red work) (R5)
 *  S3  red→green: budget extension fires; verified files auto-flip to
 *      done in the plan state (R7 + R4)
 *  S3b lone red pytest round (no other bash) still arms the budget — the
 *      guard-sim-found R7 arming bug
 *  S4  empty-reply nudges do NOT burn the iteration budget (R3): with a
 *      tiny budget the turn still completes
 *  S5  budget ceiling: bonus is clamped to +50% and the max-iterations
 *      warn reports the REAL effective budget (R7 honest accounting)
 *
 * Global invariants asserted per scenario:
 *  I1  turnOutcome is never a lie (completed ⇔ verified green ending)
 *  I2  frozen files are never edited while frozen
 *  I3  the effective budget never exceeds maxIterations + clamp
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (c, n) => { if (c) { pass++; console.log("PASS  " + n); } else { fail++; console.log("FAIL  " + n); } };

const ui = {
  streams: [],
  assistantStreamStart() { const s = { onDelta() {}, end() {} }; this.streams.push(s); return s; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [],
  warn(m) { this.warns.push(m); },
  approveTool: async () => true, renderMarkdown() {},
};
const freshWarns = () => { ui.warns.length = 0; };

const baseCfg = () => {
  const cfg = loadConfig();
  cfg.nativeTools = false;
  cfg.model = "qwen2.5-coder:7b"; // text protocol — no harmony gating noise
  cfg.plugins = { enabled: false };
  cfg.permissions = { bash: "allow", write: "allow", edit: "allow" };
  return cfg;
};

/** Scripted provider over a temp workspace (same pattern as loop.test.cjs). */
function scriptedAgent(script, temp, maxIterations) {
  const cfg = baseCfg();
  cfg.maxIterations = maxIterations;
  const agent = new Agent(cfg, ui);
  let i = 0;
  agent.provider = {
    chatAuto: async (_msgs, onDelta) => {
      const text = script[Math.min(i++, script.length - 1)];
      onDelta(text);
      return { content: text, finishReason: "stop" };
    },
  };
  return agent;
}

const tool = (name, args) => `<mtool>\n${JSON.stringify({ name, args })}\n</mtool>`;
const count = (h, needle) => h.filter((m) => (m.content || "").includes(needle)).length;
const results = (h, toolName) => h.filter((m) => m.role === "user" && m.content.startsWith(`<mresult tool="${toolName}"`));

const BROKEN = 'const {test}=require("node:test");const assert=require("node:assert");test("sum",()=>{assert.strictEqual(1+1,3)});';
const FIXED  = 'const {test}=require("node:test");const assert=require("node:assert");test("sum",()=>{assert.strictEqual(1+1,2)});';

(async () => {
  let temp;

  /* ── S1: the 10/11 resurrection — same command re-runs after a rewrite ── */
  {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-sim-s1-"));
    setWorkspace(temp);
    const diag = tool("write", { path: "tests/_diag.py", content: "print('Tables: []')\n" });
    const run = tool("bash", { command: "python tests/_diag.py 2>&1" });
    const a = scriptedAgent([
      "writing diag v1\n" + diag,
      run,                                     // success #1
      run,                                     // success #2 (cap 4 for diagnostics)
      "rewrite diag v2\n" + tool("edit", { path: "tests/_diag.py", oldString: "Tables: []", newString: "Tables: [users]" }),
      run,                                     // R1: invalidated → MUST execute
      run,                                     // count 2 post-invalidation
      run,                                     // count 3 (≤ diagnostic cap 4)
      "diag re-runs verified.",
    ], temp, 20);
    await a.run("guard-sim S1: diag rewrite then re-run");
    const h = a.visibleMessages();
    const bashRes = results(h, "bash");
    assert(bashRes.length === 5, "S1: all 5 identical diag runs executed (got " + bashRes.length + ")");
    assert(bashRes.every((m) => m.content.includes("exit code: 0 (success)")), "S1: every run succeeded");
    assert(count(h, "blocked as churn") === 0, "S1: no churn block after the landed rewrite (R1+R2)");
    assert(fs.readFileSync(path.join(temp, "tests", "_diag.py"), "utf8").includes("Tables: [users]"), "S1: rewrite really landed on disk");
    assert(a.turnOutcome === "completed", "S1: honest completed outcome (I1)");
    fs.rmSync(temp, { recursive: true, force: true });
    freshWarns();
  }

  /* ── S2: churn redirect ×2 → freeze; honest unverified ending ─────────── */
  {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-sim-s2-"));
    setWorkspace(temp);
    fs.writeFileSync(path.join(temp, "subject.py"), "def alpha():\n    return 1\n", "utf8");
    fs.writeFileSync(path.join(temp, "other.txt"), "probe target\n", "utf8");
    const churnEdit = (n) => tool("edit", { path: "subject.py", oldString: "MISSING_" + n, newString: "x" });
    const probe = tool("read", { path: "other.txt" });
    const script = [];
    for (let r = 1; r <= 3; r++) script.push(churnEdit(r));
    // rounds 1-3: edit-only (allFailed) → PAUSE + REFLECTION GATE — the
    // post-fix agent DEPOSITS the demanded analysis and churn resumes
    script.push("REFLECTION: hypothesis: the failing edits guessed the contents. root cause: no read before edit. plan: read subject.py, then edit exactly.");
    for (let r = 4; r <= 5; r++) script.push(churnEdit(r));                       // gate re-opened by the deposit — churn resumes
    script.push(churnEdit(6) + "\nand a probe\n" + probe);                        // +read → HOLD → redirect #1
    for (let r = 7; r <= 11; r++) script.push(churnEdit(r));                      // rounds 7-11
    script.push(churnEdit(12) + "\nand a probe\n" + probe);                       // redirect #2 → FROZEN
    script.push(churnEdit(13));                                                   // must be REFUSED by the freeze
    script.push("I am stuck on this file.");                                      // verification nudge 1/2
    script.push("Still stuck.");                                                  // verification nudge 2/2
    script.push("Cannot verify.");                                                // honest unverified ending
    const a = scriptedAgent(script, temp, 24);
    await a.run("guard-sim S2: verify freeze behavior on a churned file");
    const h = a.visibleMessages();
    assert(count(h, "[strategy redirect]") === 2, "S2: exactly two 6-fail strategy redirects (got " + count(h, "[strategy redirect]") + ")");
    assert(count(h, "EDIT FROZEN") === 1, "S2: 3rd attempt on the same file refused by the freeze (R5)");
    assert(results(h, "edit").filter((m) => m.content.includes("oldString not found")).length === 12,
      "S2: only the 12 pre-freeze failing edits actually executed (I2)");
    assert(a["frozenFiles"].has("subject.py"), "S2: subject.py is frozen at turn end (I2)");
    assert(ui.warns.filter((w) => String(w).includes("code modified without verification")).length === 2,
      "S2: both modified-without-verification nudges fired");
    assert(ui.warns.some((w) => String(w).includes("edit without verification after 2 nudges — turn ended")),
      "S2: the turn is force-ended on unverified modifications — no quiet escape");
    assert(a.turnOutcome === "unverified", "S2: honest unverified outcome on red work, never completed (I1)");
    fs.rmSync(temp, { recursive: true, force: true });
    freshWarns();
  }

  /* ── S3: red→green — budget extension + auto-done plan files ──────────── */
  {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-sim-s3-"));
    setWorkspace(temp);
    const vt = tool("bash", { command: "node --test tests/sample.test.js 2>&1" });
    const a = scriptedAgent([
      "plan\n" + tool("plan", { objective: "make the sample test pass", files: "tests/sample.test.js: pending", next_step: "fix the assertion", open_issue: "" }),
      "write broken\n" + tool("write", { path: "tests/sample.test.js", content: BROKEN }),
      vt,                                                        // RED round (lone failing verification)
      "write fix\n" + tool("write", { path: "tests/sample.test.js", content: FIXED }),
      vt,                                                        // GREEN round
      "the sample test now passes.",
    ], temp, 20);
    await a.run("guard-sim S3: fix the failing sample test");
    const h = a.visibleMessages();
    assert(ui.warns.some((w) => String(w).includes("red→green: iteration budget extended by +")), "S3: adaptive budget extension fired (R7)");
    assert(a.getTaskState() && a.getTaskState().files.includes("tests/sample.test.js: done"),
      "S3: plan files auto-flipped pending→done after green (R4)");
    assert(a["verifiedFiles"].has("tests/sample.test.js"), "S3: green verification marked the file verified");
    assert(results(h, "bash").some((m) => m.content.includes("pass 1") || m.content.includes("exit code: 0 (success)")),
      "S3: the green run is in history with real success");
    assert(a.turnOutcome === "completed", "S3: honest completed outcome after a REAL green (I1)");
    fs.rmSync(temp, { recursive: true, force: true });
    freshWarns();
  }

  /* ── S3b: lone red pytest round arms the budget (the R7 arming bug) ───── */
  {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-sim-s3b-"));
    setWorkspace(temp);
    // one round: ONLY a failing verification-class bash (no write, no other bash)
    const a = scriptedAgent([
      tool("write", { path: "tests/sample.test.js", content: BROKEN }),
      tool("bash", { command: "node --test tests/sample.test.js 2>&1" }),   // lone RED
      tool("write", { path: "tests/sample.test.js", content: FIXED }),
      tool("bash", { command: "node --test tests/sample.test.js 2>&1" }),   // GREEN
      "passes now.",
    ], temp, 20);
    await a.run("guard-sim S3b: repair the sample test");
    assert(ui.warns.some((w) => String(w).includes("red→green: iteration budget extended by +")),
      "S3b: lone-red round armed the budget — extension fired after green (R7 arming fix)");
    fs.rmSync(temp, { recursive: true, force: true });
    freshWarns();
  }

  /* ── S4: empty-reply nudges are FREE rounds (R3) ───────────────────────── */
  {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-sim-s4-"));
    setWorkspace(temp);
    const a = scriptedAgent([
      "",                                                     // nudge 1/2 (free)
      "",                                                     // nudge 2/2 (free)
      tool("bash", { command: "echo sim-s4-ok" }),            // real work (burn 1, resets nudge budget)
      "",                                                     // nudge 1/2 again (free)
      "sim-s4 done.",
    ], temp, 4);                                              // budget 4: with R3 the turn completes;
                                                              // without it the 4 empty rounds alone exhaust it
    await a.run("guard-sim S4: empty rounds must not kill a small budget");
    const h = a.visibleMessages();
    // ITEM 3 (bench 0 / A-2): the empty round AFTER the real bash is a
    // collapse-after-tool → it goes through the dedicated recovery ladder
    // (attempt 1: [system harness notice]) instead of the generic nudge.
    assert(ui.warns.filter((w) => String(w).includes("continuation nudge sent")).length === 2,
      "S4: 2 free nudges pre-tool (the post-tool empty is a collapse, not a nudge)");
    assert(ui.warns.some((w) => String(w).includes("collapsed round recovered (attempt 1/2)")),
      "S4: post-tool empty round → collapse-recovery ladder (item 3, attempt 1)");
    assert(results(h, "bash").some((m) => m.content.includes("sim-s4-ok")), "S4: the real command executed");
    assert(a.turnOutcome === "completed", "S4: turn completed under a tiny budget — nudges free, collapse retry burns one step");
    fs.rmSync(temp, { recursive: true, force: true });
    freshWarns();
  }

  /* ── S5: budget ceiling — clamped extension + honest effective count ───── */
  {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-sim-s5-"));
    setWorkspace(temp);
    const vt = tool("bash", { command: "node --test tests/sample.test.js 2>&1" });
    const a = scriptedAgent([
      tool("write", { path: "tests/sample.test.js", content: BROKEN }),
      vt,                                                     // red
      tool("write", { path: "tests/sample.test.js", content: FIXED }),
      vt,                                                     // green → grant 4 CLAMPED to ceil(4/2)=2 (budget 4+2=6)
      tool("write", { path: "tests/sample.test.js", content: BROKEN }),
      vt,                                                     // red
      tool("write", { path: "tests/sample.test.js", content: FIXED }),
      vt,                                                     // green #2 (bonus already at cap)
      "never reached — budget ceiling ends the turn first.",
    ], temp, 4);
    await a.run("guard-sim S5: budget ceiling and honest accounting");
    const lastWarn = String(ui.warns[ui.warns.length - 1] ?? "");
    assert(ui.warns.some((w) => String(w).includes("red→green: iteration budget extended by +")), "S5: extension granted on first green");
    assert(lastWarn.includes("max tool iterations (6)"),
      "S5: honest effective budget = 4+2 (clamped at +50%; uncapped grant would say 8) (R7, I3)");
    assert(a.turnOutcome === "max-iterations", "S5: ceiling ends the turn honestly, never a fake completed (I1)");
    fs.rmSync(temp, { recursive: true, force: true });
    freshWarns();
  }

  /* ── S6: the live 10/11 report↔challenge ping-pong (daily-tasks session) ──
     failure → green verification with NO code edit → completion report.
     OLD behavior: hadPriorFailure stayed true (only code edits armed
     pendingVerification), so activeFailure challenged EVERY completion
     report forever — 5 identical reports, each green, each challenged,
     advisory-redirected between them; the user stopped the turn manually.
     FIX: (1) reconcileRoundOutcome unified — a passing bash clears the
     failure state in BOTH families; (2) shouldChallenge believes a
     green-verified completion claim. */
  {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-sim-s6-"));
    setWorkspace(temp);
    fs.mkdirSync(path.join(temp, "tests"));
    fs.writeFileSync(path.join(temp, "tests", "broken.test.js"),
      'const {test}=require("node:test");const assert=require("node:assert");test("broken",()=>{assert.strictEqual(1+1,3)});', "utf8");
    fs.writeFileSync(path.join(temp, "tests", "ok.test.js"),
      'const {test}=require("node:test");const assert=require("node:assert");test("ok",()=>{assert.strictEqual(1+1,2)});', "utf8");
    const a = scriptedAgent([
      tool("bash", { command: "node --test tests/broken.test.js 2>&1" }),   // RED (hadPriorFailure armed, no edit)
      tool("bash", { command: "node --test tests/ok.test.js 2>&1" }),       // GREEN verification — NO code edit in between
      "✅ تم بناء تطبيق المهام اليومية بنجاح! كل الاختبارات نجحت والتطبيق شغال بدون أخطاء.", // the completion report
    ], temp, 20);
    await a.run("guard-sim S6: verify the completed app one final time");
    const h = a.visibleMessages();
    assert(count(h, "[continue challenge]") === 0, "S6: green-verified completion claim NOT challenged (ping-pong fix)");
    assert(a.turnOutcome === "completed", "S6: the turn ends honestly completed after a green verification (I1)");
    const bashRes = results(h, "bash");
    assert(bashRes.length === 2 && bashRes[1].content.includes("exit code: 0 (success)"),
      "S6: red then green both executed, green is the last state");
    fs.rmSync(temp, { recursive: true, force: true });
    freshWarns();
  }

  console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
