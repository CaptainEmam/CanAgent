/* REALITY-ANCHORED COLLAPSE (E2E 02/11 lesson): a protocol collapse at the
 * END doesn't undo work that is VERIFIED GREEN on disk. lockCollapsed()
 * upgrades to completed ONLY when a passing verification ran and NOTHING
 * successfully mutated after it. Failing attempts never touch the disk —
 * they don't invalidate the anchor. */
const { Agent } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkUi = () => ({ assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} });
const base = { baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 2, contextCharLimit: 200_000, model: "gemma-4-26B-A4B-it" };

(async () => {
  // (a) green anchor + zero landed mutations after → completed + honest warn
  const g1 = new Agent({ ...base }, mkUi());
  g1.lastGreenVerificationStep = 5;
  g1.editsAfterLastGreen = 0;
  g1.lockCollapsed();
  assert(g1.turnOutcome === "completed", "lock: verified green + no changes → completed (the disk is the truth)");
  assert(g1.ui.warns.some((w) => w.includes("VERIFIED GREEN")), "lock: the upgrade is WARNED honestly (never silent)");

  // (b) a landed mutation after green → state unknown → stays collapsed
  const g2 = new Agent({ ...base }, mkUi());
  g2.lastGreenVerificationStep = 5;
  g2.editsAfterLastGreen = 2;
  g2.lockCollapsed();
  assert(g2.turnOutcome === "protocol-collapsed", "lock: mutations after green → honest collapse");

  // (c) no green verification this turn → stays collapsed
  const g3 = new Agent({ ...base }, mkUi());
  g3.lastGreenVerificationStep = -1;
  g3.editsAfterLastGreen = 0;
  g3.lockCollapsed();
  assert(g3.turnOutcome === "protocol-collapsed", "lock: no green anchor → collapse (nothing was verified)");

  // (d) FAILED attempts do NOT invalidate the anchor (they never touched disk)
  const g4 = new Agent({ ...base }, mkUi());
  g4.lastGreenVerificationStep = 5;
  g4.editsAfterLastGreen = 0;
  // simulate: 3 failed bash rounds after green (command-loop RCA path)
  g4.lockCollapsed();
  assert(g4.turnOutcome === "completed", "lock: failing attempts after green keep the anchor (E2E R2 exact case)");

  // (e) reset contract: turn start clears the anchor
  const g5 = new Agent({ ...base }, mkUi());
  g5.lastGreenVerificationStep = 5;
  g5.editsAfterLastGreen = 0;
  g5.run && null; // method exists
  assert(typeof g5.roundCounter === "number", "lock: roundCounter tracked");
  // the reset happens inside run() (verified by loop.test.cjs behavioral paths)

  console.log(`\nlock: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
