/* Package 22 Phase C (TDD RED -> GREEN):
 * Deep RCA UI accuracy fixes from team_tracker_final (80m session screenshots):
 *  1. `ui/task-plan.js`:
 *     - Files in `error` state (`test-RED`) ARE written on disk and MUST be counted
 *       in `written` (e.g. 28 created/edited + 2 test-RED => `written === 30`, NOT 28).
 *     - Exposes exact `red` count (`red === 2`) and `formatTaskPlanCount(vm, lang)`
 *       rendering e.g. `0 / 30 · 30 written · 2 red` clearly.
 *     - Regression: normal pending / created / edited / verified states unchanged.
 *  2. `ui/evidence-card.js`:
 *     - Captures `failed` and `error(s)` alongside `passed` even when separated by
 *       `N warnings` (e.g. `38 passed, 53 warnings, 1 error in 9.40s` => summary
 *       includes BOTH `38 passed` and `1 error`, NEVER bare `Failed verification: 38 passed`).
 *     - Handles combined `1 failed, 37 passed, 51 warnings, 1 error` and prevents any
 *       visual contradiction (`Failed verification: N passed` without failure/error).
 *     - Regression: clean green pytest (`38 passed in 1.2s`), unittest (`Ran 12 tests`),
 *       and standard `N failed` outputs keep working cleanly.
 */
"use strict";

const taskPlan = require("../ui/task-plan.js");
const { EvidenceTracker } = require("../ui/evidence-card.js");

let pass = 0;
let fail = 0;
const assert = (cond, msg) => {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
};

/* ── 1) task-plan.js: test-RED files counted in `written`, `red` exposed, counter shows `2 red` ── */
{
  const files = [];
  for (let i = 1; i <= 28; i++) {
    files.push(`team_tracker_final/app/file_${i}.py: ${i % 2 === 0 ? "edited" : "created"}`);
  }
  files.push("team_tracker_final/tests/test_auth.py: test-RED");
  files.push("team_tracker_final/tests/test_users.py: test-RED");

  const vm = taskPlan.parseTaskPlan(
    {
      objective: "Build team_tracker_final",
      files: files.join("\n"),
      nextStep: "Stopped — repeated failures without passing verification",
      openIssue: "Tests failed: 1 error",
    },
    "C:\\Users\\Dev\\Desktop\\88",
  );

  assert(
    vm && vm.total === 30 && vm.done === 0,
    `pkg22c [tp-total]: 30 total files, 0 verified (total=${vm?.total}, done=${vm?.done})`,
  );
  assert(
    vm && vm.written === 30,
    `pkg22c [tp-written-includes-red]: 28 created/edited + 2 test-RED = 30 written, NOT 28 (got written=${vm?.written})`,
  );
  assert(
    vm && vm.red === 2,
    `pkg22c [tp-red-count]: exposes red === 2 for the two test-RED files (got red=${vm?.red})`,
  );
  assert(
    typeof taskPlan.formatTaskPlanCount === "function",
    `pkg22c [tp-format-export]: formatTaskPlanCount helper is exported from ui/task-plan.js`,
  );
  if (typeof taskPlan.formatTaskPlanCount === "function") {
    const labelEn = taskPlan.formatTaskPlanCount(vm, "en");
    assert(
      labelEn.includes("0 / 30") && labelEn.includes("30 written") && labelEn.includes("2 red"),
      `pkg22c [tp-format-en]: counter clearly displays '0 / 30 · 30 written · 2 red' (got=${JSON.stringify(labelEn)})`,
    );
    const labelAr = taskPlan.formatTaskPlanCount(vm, "ar");
    assert(
      labelAr.includes("0 / 30") && labelAr.includes("30 مكتوب") && labelAr.includes("2"),
      `pkg22c [tp-format-ar]: Arabic counter displays 30 مكتوب and 2 red count (got=${JSON.stringify(labelAr)})`,
    );
  }
}

/* ── 2) task-plan.js regression: pending vs written vs verified normal cases ── */
{
  const vmNormal = taskPlan.parseTaskPlan(
    {
      objective: "Normal app",
      files: "a.py: verified\nb.py: created\nc.py: pending",
      nextStep: "Create c.py",
      openIssue: "",
    },
    "",
  );
  assert(
    vmNormal.total === 3 && vmNormal.done === 1 && vmNormal.written === 2 && vmNormal.red === 0 && !vmNormal.hasError,
    `pkg22c [tp-regression-normal]: pending is NOT counted in written; done=1, written=2, red=0 (got=${JSON.stringify({ total: vmNormal.total, done: vmNormal.done, written: vmNormal.written, red: vmNormal.red })})`,
  );

  const vmAllDone = taskPlan.parseTaskPlan(
    {
      objective: "Done app",
      files: "a.py: done\nb.py: verified",
      nextStep: "All planned files verified",
      openIssue: "",
    },
    "",
  );
  assert(
    vmAllDone.isDone === true && vmAllDone.done === 2 && vmAllDone.written === 2 && vmAllDone.red === 0,
    `pkg22c [tp-regression-done]: all-verified plan keeps isDone=true, done=2, written=2, red=0`,
  );
}

/* ── 3) evidence-card.js: captures error/failed alongside passed (fixes 'Failed verification: 38 passed') ── */
{
  const tr = new EvidenceTracker("C:/Users/Dev/Desktop/88");
  tr.feed({ type: "tool-start", id: "b1", name: "bash", args: { command: "python -m pytest tests/ -v --tb=short 2>&1" } });
  tr.feed({
    type: "tool-done",
    id: "b1",
    name: "bash",
    seq: 1,
    meta: {
      outputPreview: [
        "=========================== short test summary info ===========================",
        "ERROR tests/test_users.py::test_user_cannot_delete_user - sqlalchemy.exc.Inte...",
        "================== 38 passed, 53 warnings, 1 error in 9.40s ===================",
        "exit code: 1 (FAILED)",
      ].join("\n"),
    },
  });
  tr.feed({ type: "done", outcome: "verification-stalled" });
  const snap = tr.snapshot();

  assert(
    snap.kind === "failed" && snap.status.includes("1 error") && snap.status.includes("38 passed"),
    `pkg22c [ev-passed-and-error]: status includes BOTH '38 passed' and '1 error' (got=${JSON.stringify(snap.status)})`,
  );
  assert(
    !/^Failed verification:\s*\d+\s+passed\s*$/i.test(snap.status),
    `pkg22c [ev-no-contradiction]: card NEVER displays contradictory 'Failed verification: 38 passed' alone (got=${JSON.stringify(snap.status)})`,
  );
}

/* ── 4) evidence-card.js: combined failed + passed + warnings + errors ── */
{
  const tr2 = new EvidenceTracker("C:/ws");
  tr2.feed({ type: "tool-start", id: "b2", name: "bash", args: { command: "python -m pytest tests/ -v" } });
  tr2.feed({
    type: "tool-done",
    id: "b2",
    name: "bash",
    seq: 1,
    meta: {
      outputPreview: [
        "============= 1 failed, 37 passed, 51 warnings, 1 error in 10.12s =============",
        "exit code: 1 (FAILED)",
      ].join("\n"),
    },
  });
  const snap2 = tr2.snapshot();
  assert(
    snap2.kind === "failed" &&
      snap2.status.includes("1 failed") &&
      snap2.status.includes("37 passed") &&
      snap2.status.includes("1 error"),
    `pkg22c [ev-failed-passed-error]: status preserves failed + passed + error together (got=${JSON.stringify(snap2.status)})`,
  );
}

/* ── 5) evidence-card.js: failed exit with only passed count still avoids bare 'Failed verification: N passed' ── */
{
  const tr3 = new EvidenceTracker("C:/ws");
  tr3.feed({ type: "tool-start", id: "b3", name: "bash", args: { command: "python -m pytest tests/" } });
  tr3.feed({
    type: "tool-done",
    id: "b3",
    name: "bash",
    seq: 1,
    meta: {
      outputPreview: "3 passed\nTraceback (most recent call last):\nRuntimeError: teardown crash\nexit code: 1",
    },
  });
  const snap3 = tr3.snapshot();
  assert(
    snap3.kind === "failed" && !/^Failed verification:\s*3 passed\s*$/i.test(snap3.status),
    `pkg22c [ev-fail-guard]: non-zero exit with only '3 passed' never renders bare 'Failed verification: 3 passed' (got=${JSON.stringify(snap3.status)})`,
  );
}

/* ── 6) evidence-card.js regression: clean green pytest & unittest keep working normally ── */
{
  const trGreen = new EvidenceTracker("C:/ws");
  trGreen.feed({ type: "tool-start", id: "g1", name: "bash", args: { command: "python -m pytest tests/ -q" } });
  trGreen.feed({
    type: "tool-done",
    id: "g1",
    name: "bash",
    seq: 1,
    meta: { outputPreview: "================== 38 passed, 12 warnings in 4.20s ==================\nexit code: 0 (success)" },
  });
  const snapGreen = trGreen.snapshot();
  assert(
    snapGreen.kind === "verified" && snapGreen.greenLive === true && snapGreen.status.includes("38 passed"),
    `pkg22c [ev-regression-green]: clean green pytest keeps Verified: 38 passed (got=${JSON.stringify(snapGreen.status)})`,
  );

  const trUnit = new EvidenceTracker("C:/ws");
  trUnit.feed({ type: "tool-start", id: "u1", name: "bash", args: { command: "python -m unittest discover" } });
  trUnit.feed({
    type: "tool-done",
    id: "u1",
    name: "bash",
    seq: 1,
    meta: { outputPreview: "Ran 12 tests in 0.31s\n\nOK\nexit code: 0 (success)" },
  });
  const snapUnit = trUnit.snapshot();
  assert(
    snapUnit.kind === "verified" && snapUnit.status.includes("Ran 12 tests"),
    `pkg22c [ev-regression-unittest]: unittest summary stays intact (got=${JSON.stringify(snapUnit.status)})`,
  );
}

console.log(`\nPackage 22 Phase C: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
