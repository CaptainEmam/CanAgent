/* Deep RCA Phase 3 — Phase FSM + Fresh-Context Diagnostic Subagent + Post-Green Delivery Gate
 * Model-agnostic regression suite verifying:
 *   1) AgentPhaseFSM lifecycle transitions (PLAN -> BUILD -> DIAGNOSE -> LIVE_VERIFY -> READY_TO_DELIVER)
 *   2) Fresh-Context Diagnosis trigger caps (streak>=3, <=1/fingerprint, <=2/turn) + graceful mock fallback
 *   3) Full Agent integration: 3× same-error failure triggers isolated provider.chat() diagnosis & unlocks fix
 *   4) Full Agent integration: Post-green victory-lap (plan/pytest spam) gets [goal satisfied] nudge and
 *      concludes cleanly as `completed` instead of burning iterations to `max-iterations`
 * Author: CanAgent */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");
const {
  AgentPhaseFSM,
  POST_READY_NUDGE_AT,
  POST_READY_CAP_AT,
  FRESH_DIAGNOSE_STREAK_AT,
} = require("../dist/agent/phase-fsm.js");
const { runFreshContextDiagnosis, extractReferencedFiles } = require("../dist/agent/fresh-diagnose.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS ", msg);
  } else {
    fail++;
    console.error("FAIL ", msg);
  }
}

function mkUi() {
  const warns = [];
  return {
    warns,
    info() {},
    warn(m) { warns.push(String(m)); },
    error(m) { warns.push("ERR:" + m); },
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    roundStart() {},
    assistantText() {},
    assistantThinking() {},
    toolStart() {},
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    askPermission: async () => "allow",
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated() {},
  };
}

const baseCfg = {
  model: "generic-model",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 30,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  adaptiveThinking: false,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-p3-"));
  setWorkspace(ws);

  try {
    /* ── 1) AgentPhaseFSM unit transitions & caps ── */
    {
      const fsm = new AgentPhaseFSM();
      const baseFacts = {
        touchedCount: 0,
        ranVerify: false,
        verifiedGreen: false,
        redVerify: false,
        errorFingerprint: "",
        hasMutatedFiles: true,
        isCleanGreenOnDisk: false,
        hasOpenFailedTests: false,
        hasUiSurface: true,
        uiSatisfied: false,
        reviewPending: false,
        isWrapUpAction: false,
        fileFrozenThisRound: false,
      };

      // BUILD
      const vBuild = fsm.observeRound({ ...baseFacts, touchedCount: 1 });
      assert(vBuild.phase === "BUILD" && !vBuild.triggerFreshDiagnose, "p3-1a [build]: mutation enters BUILD");

      // DIAGNOSE 1..3 on same error -> 3rd triggers fresh diagnosis!
      const vD1 = fsm.observeRound({ ...baseFacts, redVerify: true, hasOpenFailedTests: true, errorFingerprint: "nn.py:42|AssertionError" });
      const vD2 = fsm.observeRound({ ...baseFacts, redVerify: true, hasOpenFailedTests: true, errorFingerprint: "nn.py:42|AssertionError" });
      const vD3 = fsm.observeRound({ ...baseFacts, redVerify: true, hasOpenFailedTests: true, errorFingerprint: "nn.py:42|AssertionError" });
      const vD4 = fsm.observeRound({ ...baseFacts, redVerify: true, hasOpenFailedTests: true, errorFingerprint: "nn.py:42|AssertionError" });
      assert(
        vD1.phase === "DIAGNOSE" && !vD1.triggerFreshDiagnose && !vD2.triggerFreshDiagnose &&
          vD3.sameErrorStreak === FRESH_DIAGNOSE_STREAK_AT && vD3.triggerFreshDiagnose === true &&
          vD4.triggerFreshDiagnose === false,
        "p3-1b [fresh-diag-cap]: fresh diagnosis fires strictly on 3rd same-error failure and does NOT repeat for same fingerprint",
      );

      // Unit tests green, UI E2E still pending -> LIVE_VERIFY
      const vLive = fsm.observeRound({
        ...baseFacts,
        ranVerify: true,
        verifiedGreen: true,
        isCleanGreenOnDisk: true,
        hasUiSurface: true,
        uiSatisfied: false,
      });
      assert(vLive.phase === "LIVE_VERIFY" && !vLive.nudgeDeliver, "p3-1c [live-verify]: waits in LIVE_VERIFY while UI E2E pending");

      // Live UI E2E satisfied -> transitions to READY_TO_DELIVER
      const vReady = fsm.observeRound({
        ...baseFacts,
        isCleanGreenOnDisk: true,
        hasUiSurface: true,
        uiSatisfied: true,
      });
      assert(vReady.phase === "READY_TO_DELIVER" && vReady.postReadyToolRounds === 0, "p3-1d [ready]: transitions to READY_TO_DELIVER");

      // Wrap-up close action does NOT penalize postReadyToolRounds
      const vClose = fsm.observeRound({
        ...baseFacts,
        isCleanGreenOnDisk: true,
        uiSatisfied: true,
        isWrapUpAction: true,
      });
      assert(vClose.postReadyToolRounds === 0 && !vClose.nudgeDeliver, "p3-1e [wrapup-free]: wrap-up close does not increment postReadyToolRounds");

      // Redundant post-ready rounds: 2 -> nudgeDeliver, 5 -> forceCompleteReady
      let nudgedAt = -1;
      let forcedAt = -1;
      for (let i = 1; i <= POST_READY_CAP_AT; i++) {
        const vr = fsm.observeRound({ ...baseFacts, isCleanGreenOnDisk: true, uiSatisfied: true });
        if (vr.nudgeDeliver) nudgedAt = i;
        if (vr.forceCompleteReady) forcedAt = i;
      }
      assert(
        nudgedAt === POST_READY_NUDGE_AT && forcedAt === POST_READY_CAP_AT,
        `p3-1f [post-ready-cap]: nudge at ${nudgedAt} (expected ${POST_READY_NUDGE_AT}), forceComplete at ${forcedAt} (expected ${POST_READY_CAP_AT})`,
      );

      // Fresh edit immediately resets back to BUILD
      const vEditBack = fsm.observeRound({ ...baseFacts, touchedCount: 1, isCleanGreenOnDisk: false, uiSatisfied: true });
      assert(vEditBack.phase === "BUILD" && vEditBack.postReadyToolRounds === 0, "p3-1g [edit-reopens]: real edit transitions cleanly back to BUILD");
    }

    /* ── 2) runFreshContextDiagnosis unit + mock safety ── */
    {
      const dir = path.join(ws, "diag-unit");
      fs.mkdirSync(dir, { recursive: true });
      const eng = path.join(dir, "engine.py");
      fs.writeFileSync(eng, "def grad(y_pred, y_true):\n    return (y_pred - y_true) / 4\n", "utf8");

      const refs = extractReferencedFiles(`File "${eng}", line 2, in grad\nAssertionError: too slow`, [eng], dir);
      assert(refs.length === 1 && refs[0] === eng, "p3-2a [extract-refs]: locates workspace file from traceback");

      // Graceful null when provider has no .chat()
      const noChat = await runFreshContextDiagnosis({
        provider: { chatTools: async () => ({ content: "", finishReason: "stop" }) },
        cwd: dir,
        errorFingerprint: "engine.py:2|AssertionError",
        failureOutput: "AssertionError: loss stuck",
        candidateFiles: [eng],
        recentFailures: [],
      });
      assert(noChat === null, "p3-2b [mock-safe]: degrades silently to null when provider lacks chat()");

      // Full clean-context call resets one-shots and formats structured diagnosis
      let resetCalled = false;
      let capturedMsgs = null;
      const diag = await runFreshContextDiagnosis({
        provider: {
          resetOneShots() { resetCalled = true; },
          chat: async (msgs) => {
            capturedMsgs = msgs;
            return {
              content: "1. ROOT CAUSE (engine.py:2): gradient is divided by batch size twice.\n2. WHY PRIOR ATTEMPTS FAILED: only adjusted learning rate.\n3. MINIMAL EXACT FIX: remove / 4 in grad().",
              finishReason: "stop",
            };
          },
        },
        cwd: dir,
        errorFingerprint: "engine.py:2|AssertionError",
        failureOutput: `File "${eng}", line 2\nAssertionError: loss stuck at 0.59`,
        candidateFiles: [eng],
        recentFailures: ["FAILED test_xor - loss 0.59"],
      });
      assert(
        resetCalled &&
          capturedMsgs &&
          capturedMsgs.length === 2 &&
          capturedMsgs[1].content.includes("def grad(") &&
          Boolean(diag && diag.includes("[fresh-context diagnosis]") && diag.includes("ROOT CAUSE")),
        "p3-2c [fresh-call]: resets one-shots, sends clean 2-message prompt with disk code, returns formatted diagnosis",
      );
    }

    /* ── 3) Agent integration: 3× same-error failure automatically runs Fresh-Context Diagnosis ── */
    {
      const dir = path.join(ws, "agent-fresh-diag");
      fs.mkdirSync(dir, { recursive: true });
      setWorkspace(dir);
      const calcPath = path.join(dir, "calc.py");

      const ui = mkUi();
      const agent = new Agent(baseCfg, ui);
      let pytestRuns = 0;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => {
          pytestRuns++;
          if (pytestRuns <= 3) {
            return {
              output: `stdout:\nFile "${calcPath}", line 2, in add\nFAILED tests/test_calc.py::test_add - AssertionError: assert 1 == 3\n1 failed in 0.1s\nexit code: 1 (FAILED)`,
            };
          }
          return { output: "stdout:\n5 passed in 0.1s\nexit code: 0 (success)" };
        },
      });

      let round = 0;
      let freshChatCalls = 0;
      let sawFreshDiagInMainLoop = false;
      agent.provider = {
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest() {},
        resetOneShots() {},
        chat: async () => {
          freshChatCalls++;
          return {
            content: "1. ROOT CAUSE (calc.py:2): returns a - b instead of a + b.\n2. WHY PRIOR ATTEMPTS FAILED: did not change operator.\n3. MINIMAL EXACT FIX: return a + b.",
            finishReason: "stop",
          };
        },
        chatTools: async (msgs) => {
          round++;
          if (msgs.some((m) => String(m.content || "").includes("[fresh-context diagnosis]"))) {
            sawFreshDiagInMainLoop = true;
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w1", name: "write", args: { path: calcPath, content: "def add(a, b):\n    return a - b\n" } }],
            };
          }
          if (round >= 2 && round <= 4) {
            // 3 consecutive failing pytest runs on same fingerprint (distinct commands to avoid dup-skip)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `t${round}`, name: "bash", args: { command: `python -m pytest tests/test_calc.py -v --tb=short -k add_${round}` } }],
            };
          }
          if (round === 5) {
            // Apply fix informed by fresh-context diagnosis
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e1", name: "edit", args: { path: calcPath, oldString: "return a - b", newString: "return a + b" } }],
            };
          }
          if (round === 6) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "t6", name: "bash", args: { command: "python -m pytest tests/test_calc.py -v" } }],
            };
          }
          return { content: "Fixed add() and all 5 tests pass.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Create calc.py and make tests pass");
      assert(
        freshChatCalls === 1 && sawFreshDiagInMainLoop && ui.warns.some((w) => /fresh-context diagnostic/i.test(w)),
        `p3-3a [agent-fresh-diag]: 3rd same-error failure invokes isolated fresh-context diagnosis once (calls=${freshChatCalls}, seen=${sawFreshDiagInMainLoop})`,
      );
      assert(
        agent.turnOutcome === "completed",
        `p3-3b [agent-recovers]: agent applies fix and completes cleanly (outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 4) Agent integration: Post-green victory-lap loop is nudged and concluded as completed ── */
    {
      const dir = path.join(ws, "agent-post-ready");
      fs.mkdirSync(dir, { recursive: true });
      setWorkspace(dir);
      const appPath = path.join(dir, "app.py");

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 30 }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n25 passed in 0.4s\nexit code: 0 (success)" }),
      });

      let round = 0;
      let sawDeliverNudge = false;
      agent.provider = {
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest() {},
        resetOneShots() {},
        chatTools: async (msgs) => {
          round++;
          if (msgs.some((m) => String(m.content || "").includes("[goal satisfied — deliver now]"))) {
            sawDeliverNudge = true;
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w1", name: "write", args: { path: appPath, content: "def ok():\n    return True\n" } }],
            };
          }
          if (round === 2) {
            // Passing test suite -> enters READY_TO_DELIVER
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest -v" } }],
            };
          }
          // Rounds 3+: stubborn post-green victory lap (alternating list & pytest without stopping)
          if (round % 2 === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `l${round}`, name: "list", args: { path: dir } }],
            };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `p${round}`, name: "bash", args: { command: `python -m pytest -v --color=no` } }],
          };
        },
      };

      await agent.run("Create app.py and verify tests pass");
      assert(
        sawDeliverNudge && ui.warns.some((w) => /directed to deliver final summary/i.test(w)),
        `p3-4a [ready-nudge]: post-green redundant rounds trigger READY_TO_DELIVER nudge (seen=${sawDeliverNudge})`,
      );
      assert(
        agent.turnOutcome === "completed" && round <= 8,
        `p3-4b [ready-cap]: stops stubborn post-green victory lap cleanly as completed at <=8 rounds instead of max-iterations (rounds=${round}, outcome=${agent.turnOutcome})`,
      );
    }
  } finally {
    setWorkspace(prevCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nDeep RCA Phase 3 tests: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
