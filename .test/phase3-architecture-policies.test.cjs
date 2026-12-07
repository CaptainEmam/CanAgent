/**
 * Phase 3 Architecture & Unified Policy Tests:
 *  1) Modular decomposition DoD: src/agent/agent.ts < 2,000 lines + all 6 extracted
 *     modules load cleanly + all backward-compatible exports preserved on agent.js.
 *  2) ThinkingPolicy: cap-cut escalation (1st/2nd/3rd+ sticky), green reset,
 *     collapse-ladder OR semantics, post-green routine browser suppression &
 *     safety exemptions (WARNING:, DOM HEALTH issues, repeated mutating clicks).
 *  3) CompletionPolicy: verify classification, UI syntax-only exclusion, web-ui
 *     file protection, Reviewer verdict classification (issues / retracted /
 *     negated / incomplete), and unified evaluateWriteGate.
 *  4) Workspace-map & TEL helpers: harnessNotice formatting, probeSmartWorkspace,
 *     isPlanModeMutatingBash.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const agentMod = require("../dist/agent/agent.js");
const { ThinkingPolicy } = require("../dist/agent/thinking-policy.js");
const completionMod = require("../dist/agent/completion-policy.js");
const { TurnVerificationState } = require("../dist/agent/verification-state.js");
const wsMap = require("../dist/agent/workspace-map.js");
const telMod = require("../dist/agent/tel-parser.js");
const dispatchMod = require("../dist/agent/tool-dispatch.js");
const turnLoopMod = require("../dist/agent/turn-loop.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
}

// 1) Architecture & Size Gate
{
  const agentSrc = fs.readFileSync(path.join(__dirname, "..", "src", "agent", "agent.ts"), "utf8");
  const lineCount = agentSrc.split(/\r?\n/).length;
  assert(lineCount < 2000, `1a: src/agent/agent.ts is under 2,000 lines (got ${lineCount})`);
  assert(typeof dispatchMod.execToolCallImpl === "function" && typeof dispatchMod.runTurnTeardown === "function", "1b: tool-dispatch module exports core handlers");
  assert(typeof turnLoopMod.runTurnLoop === "function", "1c: turn-loop module exports runTurnLoop");
  const requiredExports = [
    "Agent",
    "PARALLEL_READONLY_TOOLS",
    "PLAN_MODE_BLOCKED_TOOLS",
    "isPlanModeMutatingBash",
    "isThrowawayScaffoldPath",
    "looksLikeDroppedActionIntent",
    "extractHarmonyTel",
    "extractGemmaTel",
    "collapseRepeatedBlocks",
    "collapseDegenerateRepetition",
    "DIAGNOSTIC_CMD_RE",
    "extractToolCalls",
    "parseOneTool",
  ];
  const missing = requiredExports.filter((k) => !(k in agentMod));
  assert(missing.length === 0, `1d: agent.js preserves all backward-compatible exports (missing=${missing.join(",")})`);
}

// 2) ThinkingPolicy unit tests
{
  const mkProvider = () => {
    let suppressCount = 0;
    let lastTemp = null;
    return {
      suppressThinkingForNextRequest() { suppressCount++; },
      setTemperatureForNextRequest(t) { lastTemp = t; },
      get suppressCount() { return suppressCount; },
      get lastTemp() { return lastTemp; },
    };
  };

  // 2a: Generation-cap escalation (cut #1 one-shot -> cut #2 4 rounds -> cut #3 sticky -> cleared on green)
  const tp = new ThinkingPolicy();
  const p = mkProvider();
  const c1 = tp.onGenerationCapCut(p, 1, 1);
  assert(!c1.injectDigestNotice && p.suppressCount === 1 && !tp.isSuppressed, "2a-1: cut #1 is one-shot suppression without digest");

  const c2 = tp.onGenerationCapCut(p, 2, 1);
  assert(c2.injectDigestNotice && tp.debugState.suppressRounds === 4, "2a-2: cut #2 arms 4 suppressed rounds + digest");
  assert(tp.applyPreRequestSuppression(p) === true && tp.debugState.suppressRounds === 3, "2a-3: pre-request decrements suppressRounds");

  const c3 = tp.onGenerationCapCut(p, 3, 1);
  assert(c3.injectDigestNotice && tp.debugState.suppressSticky === true, "2a-4: cut #3 arms sticky suppression");
  tp.onVerificationGreen();
  assert(!tp.isSuppressed && tp.debugState.suppressRounds === 0 && !tp.debugState.suppressSticky, "2a-5: green verification clears sticky & multi-round suppression");

  // 2b: Post-green routine browser suppression & Phase 0 safety guards
  tp.resetForTurn();
  const p2 = mkProvider();
  const healthySnap = tp.observePostGreenRoutine(p2, {
    supervisorGuards: true,
    inPlanMode: false,
    verifiedExecutionSuccess: true,
    roundCalls: [{ name: "browser_snapshot", args: {} }],
    roundOutputs: ["[DOM HEALTH] OK"],
    roundHasFailure: false,
  });
  assert(healthySnap === true && p2.suppressCount === 1, "2b-1: healthy post-green browser_snapshot suppresses thinking");

  const warnClick = tp.observePostGreenRoutine(p2, {
    supervisorGuards: true,
    inPlanMode: false,
    verifiedExecutionSuccess: true,
    roundCalls: [{ name: "browser_click", args: { ref: "e5" } }],
    roundOutputs: ["WARNING: clicked element intercepted by <svg>"],
    roundHasFailure: false,
  });
  assert(warnClick === false && p2.suppressCount === 1, "2b-2: browser WARNING prevents thinking suppression");

  const domHealthErr = tp.observePostGreenRoutine(p2, {
    supervisorGuards: true,
    inPlanMode: false,
    verifiedExecutionSuccess: true,
    roundCalls: [{ name: "browser_snapshot", args: {} }],
    roundOutputs: ["[DOM HEALTH] ISSUES DETECTED: 1 console error"],
    roundHasFailure: false,
  });
  assert(domHealthErr === false && p2.suppressCount === 1, "2b-3: DOM HEALTH issues prevent thinking suppression");

  // First clean click suppresses; identical second click does NOT suppress
  const click1 = tp.observePostGreenRoutine(p2, {
    supervisorGuards: true,
    inPlanMode: false,
    verifiedExecutionSuccess: true,
    roundCalls: [{ name: "browser_click", args: { ref: "e9" } }],
    roundOutputs: ["Clicked e9"],
    roundHasFailure: false,
  });
  const click2 = tp.observePostGreenRoutine(p2, {
    supervisorGuards: true,
    inPlanMode: false,
    verifiedExecutionSuccess: true,
    roundCalls: [{ name: "browser_click", args: { ref: "e9" } }],
    roundOutputs: ["Clicked e9"],
    roundHasFailure: false,
  });
  assert(click1 === true && click2 === false, "2b-4: repeated identical mutating browser_click does not suppress thinking");

  // Collapse ladder OR semantics: armCollapseLadder blocks double-suppression from adaptive/red-phase
  tp.startRound();
  tp.armCollapseLadder(p2, 0.5);
  assert(p2.lastTemp === 0.5 && tp.debugState.collapseLadderArmed === true, "2b-5: armCollapseLadder sets temp=0.5 and ladder flag");
  const prevSup = p2.suppressCount;
  tp.observeAdaptiveRound(p2, { adaptiveOn: true, executedTools: true, roundHasFailure: false, verifiedGreen: true });
  assert(p2.suppressCount === prevSup, "2b-6: adaptive round respects collapseLadderArmed (no duplicate suppression)");
}

// 3) CompletionPolicy unit tests
{
  assert(completionMod.isVerifyToolCall({ name: "run_tests", args: {} }) === true, "3a-1: run_tests is a verify call");
  assert(completionMod.isVerifyToolCall({ name: "bash", args: { command: "pytest -q" } }) === true, "3a-2: pytest bash is a verify call");
  assert(completionMod.isVerifyToolCall({ name: "bash", args: { command: "echo hi" } }) === false, "3a-3: echo is not a verify call");

  assert(
    completionMod.isUiSyntaxOnlyVerify({ name: "bash", args: { command: "node --check app.js" } }, true) === true,
    "3b-1: node --check is UI syntax-only while UI E2E pending",
  );
  assert(
    completionMod.isUiSyntaxOnlyVerify({ name: "bash", args: { command: "node --check app.js" } }, false) === false,
    "3b-2: node --check is not excluded once UI E2E is satisfied",
  );

  const webUi = { surface: "web-ui", entryFile: "index.html" };
  assert(
    completionMod.isUiProtectedFile("js/app.js", webUi, true, () => false, () => false) === true &&
      completionMod.isUiProtectedFile("styles.css", webUi, true, () => false, () => false) === true &&
      completionMod.isUiProtectedFile("test/app.test.js", webUi, true, () => true, () => false) === false &&
      completionMod.isUiProtectedFile("js/app.js", webUi, false, () => false, () => false) === false,
    "3c: isUiProtectedFile protects web-ui assets while pending, exempts tests & satisfied UI",
  );

  assert(
    completionMod.classifyReviewRound([{ name: "review", args: {} }], ["ISSUES FOUND:\n- missing null check"]) === "issues",
    "3d-1: Reviewer ISSUES FOUND classified as issues",
  );
  assert(
    completionMod.classifyReviewRound([{ name: "review", args: {} }], ["PASS: no issues found across all files."]) === "pass",
    "3d-2: Reviewer negated 'no issues found' classified as pass",
  );
  assert(
    completionMod.classifyReviewRound([{ name: "review", args: {} }], ["ISSUES FOUND: minor check... actually verified OK. Final verdict: PASS."]) === "pass",
    "3d-3: Reviewer retracted ISSUES FOUND with Final verdict: PASS classified as pass",
  );
  assert(
    completionMod.classifyReviewRound([{ name: "review", args: {} }], ["Let me read the rest of the files now..."]) === "incomplete",
    "3d-4: Narration-only Reviewer output fails closed as incomplete",
  );

  // Unified evaluateWriteGate
  const vs = new TurnVerificationState();
  vs.verifiedFiles.add("app.js");
  assert(
    completionMod.evaluateWriteGate(vs, { name: "edit", args: { path: "app.js" } }, true).action === "allow",
    "3e-1: evaluateWriteGate allows edits when error or UI E2E is pending",
  );
  const g1 = completionMod.evaluateWriteGate(vs, { name: "write", args: { path: "app.js" } }, false);
  const g2 = completionMod.evaluateWriteGate(vs, { name: "write", args: { path: "app.js" } }, false);
  const g3 = completionMod.evaluateWriteGate(vs, { name: "write", args: { path: "app.js" } }, false);
  assert(
    g1.action === "locked" && g2.action === "locked" && g3.action === "hard-stop",
    `3e-2: evaluateWriteGate escalates locked -> locked -> hard-stop (got ${g1.action}/${g2.action}/${g3.action})`,
  );
}

// 4) workspace-map & tel-parser helpers
{
  const arNotice = wsMap.harnessNotice("loop break", "Stop repeating.", [{ role: "user", content: "اعمل موقع مكتبة" }]);
  assert(
    arNotice.startsWith("[system harness notice: automated guard, NOT user text] [loop break] Stop repeating.") &&
      arNotice.includes("ARABIC"),
    "4a: harnessNotice applies canonical prefix and dynamic Arabic language law",
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-p3-"));
  try {
    fs.writeFileSync(path.join(tmp, "index.html"), "<h1>Hi</h1>");
    fs.writeFileSync(path.join(tmp, "app.js"), "console.log(1);");
    const webProbe = wsMap.probeSmartWorkspace(tmp);
    assert(webProbe.isPython === false && webProbe.isLargeCode === false, "4b-1: probeSmartWorkspace detects small non-Python web repo");
    fs.writeFileSync(path.join(tmp, "requirements.txt"), "fastapi\n");
    const pyProbe = wsMap.probeSmartWorkspace(tmp);
    assert(pyProbe.isPython === true, "4b-2: probeSmartWorkspace detects Python repo via requirements.txt");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  assert(
    telMod.isPlanModeMutatingBash("echo hi > out.txt") === true &&
      telMod.isPlanModeMutatingBash("git status") === false,
    "4c: tel-parser isPlanModeMutatingBash blocks redirections and allows git status",
  );
}

console.log(`\nphase3-architecture-policies.test: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
