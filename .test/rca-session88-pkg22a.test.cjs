/* Package 22 Phase A (TDD RED -> GREEN):
 * Red-Phase Thinking Suppression (Option 1 — 1 diagnostic round per distinct error):
 * Deep RCA on team_tracker_final (80m session): after pytest failed at R040,
 * thinking stayed 100% ENABLED across 65 rounds (41,986 thinking chars, 1m-2m22s
 * per round) because Package 17-C/21-C only suppressed thinking AFTER verifiedGreen.
 *
 * Contract:
 *  1. Unit (RedPhaseThinkingController in adaptive-thinking.ts):
 *     - Build phase (no failure): never suppresses thinking.
 *     - First Red-Phase error (E1): grants 1 diagnostic round with thinking ENABLED
 *       (`suppressNext === false`), then suppresses thinking (`suppressNext === true`)
 *       for all subsequent Red-Phase rounds (`read`/`edit`/same-error `pytest`).
 *     - [MANDATORY POSITIVE #1] New undiagnosed error (E2, e.g. NameError instead of
 *       403 AssertionError): thinking IMMEDIATELY re-enables for 1 diagnostic round,
 *       then suppresses again on subsequent rounds of E2; ping-pong back to E1 stays
 *       suppressed (already diagnosed in this Red Phase).
 *     - [MANDATORY POSITIVE #2] Post-GREEN (`verifiedGreen: true`): Red-Phase state
 *       clears and thinking IMMEDIATELY returns to normal (`suppressNext === false`).
 *  2. Full Agent integration (default `adaptiveThinking: false`):
 *     - Build write -> pytest RED (403 AssertionError) -> R3 diag ENABLED ->
 *       R4 read SUPPRESSED -> R5 edit SUPPRESSED -> R6 same-error pytest SUPPRESSED ->
 *       R7 edit SUPPRESSED -> R7 pytest NEW NameError -> R8 diag RE-ENABLED ->
 *       R9 fix SUPPRESSED -> R9 pytest GREEN -> R10 Post-GREEN RE-ENABLED!
 *  3. Regression: Build-phase-only write turn keeps `suppressCalls === 0`.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const adaptive = require("../dist/agent/adaptive-thinking.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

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

function mkUi() {
  return {
    warns: [],
    statuses: [],
    errors: [],
    assistantStreamStart() {
      return { onDelta() {}, end() {} };
    },
    toolStarted() {},
    toolStatus(m) {
      this.statuses.push(String(m));
    },
    toolDone() {},
    toolError(name, err) {
      this.errors.push(`${name}: ${err}`);
    },
    warn(m) {
      this.warns.push(String(m));
    },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 20,
  nativeTools: true,
  adaptiveThinking: false,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg22a-"));
  setWorkspace(ws);

  try {
    /* ── 1) Unit: RedPhaseThinkingController state machine ── */
    {
      const RedCtrl = adaptive.RedPhaseThinkingController;
      assert(
        typeof RedCtrl === "function",
        "pkg22a [unit-export]: RedPhaseThinkingController is exported from adaptive-thinking.ts",
      );

      if (typeof RedCtrl === "function") {
        const ctrl = new RedCtrl();

        // Build phase: no red verification yet -> never suppresses
        assert(
          ctrl.observeRound({ redVerify: false, verifiedGreen: false }) === false,
          "pkg22a [unit-build]: build round does not suppress thinking",
        );

        // First error E1 (403 AssertionError) -> 1 diagnostic round WITH thinking ENABLED
        const afterRed1 = ctrl.observeRound({
          redVerify: true,
          verifiedGreen: false,
          errorFingerprint: "tests/test_users.py::test_create|AssertionError",
        });
        assert(
          afterRed1 === false,
          `pkg22a [unit-red1-diag]: first error E1 keeps thinking ENABLED for 1 diagnostic round (suppress=${afterRed1})`,
        );

        // After diagnostic round (read/edit), thinking MUST be suppressed
        const afterDiagRead = ctrl.observeRound({ redVerify: false, verifiedGreen: false });
        assert(
          afterDiagRead === true,
          `pkg22a [unit-red1-suppress-read]: after 1 diagnostic round, subsequent Red-Phase read suppresses thinking (suppress=${afterDiagRead})`,
        );

        const afterEdit = ctrl.observeRound({ redVerify: false, verifiedGreen: false });
        assert(
          afterEdit === true,
          `pkg22a [unit-red1-suppress-edit]: subsequent Red-Phase edit keeps thinking suppressed (suppress=${afterEdit})`,
        );

        // Same error E1 fails again -> stays suppressed
        const afterSameRed = ctrl.observeRound({
          redVerify: true,
          verifiedGreen: false,
          errorFingerprint: "tests/test_users.py::test_create|AssertionError",
        });
        assert(
          afterSameRed === true,
          `pkg22a [unit-red1-repeat]: repeated same error E1 stays suppressed (suppress=${afterSameRed})`,
        );

        // MANDATORY POSITIVE #1: Brand new undiagnosed error E2 (NameError) -> thinking IMMEDIATELY returns!
        const afterNewErr = ctrl.observeRound({
          redVerify: true,
          verifiedGreen: false,
          errorFingerprint: "tests/test_users.py::test_create|NameError",
        });
        assert(
          afterNewErr === false,
          `pkg22a [unit-pos1-new-err]: NEW undiagnosed error (NameError instead of 403) IMMEDIATELY re-enables thinking (suppress=${afterNewErr})`,
        );

        // After E2's 1 diagnostic round -> suppressed again
        const afterE2Diag = ctrl.observeRound({ redVerify: false, verifiedGreen: false });
        assert(
          afterE2Diag === true,
          `pkg22a [unit-pos1-after-diag]: after E2 diagnostic round, thinking suppresses again (suppress=${afterE2Diag})`,
        );

        // Ping-pong back to E1 within same Red Phase -> already diagnosed, stays suppressed!
        const pingPongE1 = ctrl.observeRound({
          redVerify: true,
          verifiedGreen: false,
          errorFingerprint: "tests/test_users.py::test_create|AssertionError",
        });
        assert(
          pingPongE1 === true,
          `pkg22a [unit-no-pingpong]: returning to already-diagnosed E1 does not re-enable thinking (suppress=${pingPongE1})`,
        );

        // MANDATORY POSITIVE #2: Tests pass (Post-GREEN) -> thinking IMMEDIATELY returns to normal!
        const afterGreen = ctrl.observeRound({ redVerify: false, verifiedGreen: true });
        assert(
          afterGreen === false,
          `pkg22a [unit-pos2-post-green]: Post-GREEN immediately clears Red Phase and restores thinking (suppress=${afterGreen})`,
        );

        // Following post-GREEN round stays normal (not suppressed by Red Phase)
        const afterGreenNext = ctrl.observeRound({ redVerify: false, verifiedGreen: false });
        assert(
          afterGreenNext === false,
          `pkg22a [unit-pos2-post-green-next]: rounds after GREEN remain normal (suppress=${afterGreenNext})`,
        );
      }
    }

    /* ── 2) Full Agent Integration: Option 1 + Mandatory Positive #1 (New Error) + Mandatory Positive #2 (Post-GREEN) ── */
    {
      const caseDir = path.join(ws, "agent-red-phase");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const appPath = path.join(caseDir, "app.py");
      const testPath = path.join(caseDir, "test_users.py");
      fs.writeFileSync(appPath, "def status():\n    return 403\n", "utf8");
      fs.writeFileSync(testPath, "from app import status\ndef test_create():\n    assert status() == 201\n", "utf8");

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, adaptiveThinking: false }, ui);

      let pytestCalls = 0;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => {
          pytestCalls++;
          if (pytestCalls === 1 || pytestCalls === 2) {
            // Error E1: 403 vs 201 (AssertionError) — occurs twice
            return {
              output:
                "stdout:\nFAILED test_users.py::test_create - AssertionError: assert 403 == 201\n1 failed in 0.12s\nexit code: 1",
            };
          }
          if (pytestCalls === 3) {
            // Error E2: Brand-new error class (NameError instead of 403!)
            return {
              output:
                "stdout:\nFAILED test_users.py::test_create - NameError: name 'CREATED_CODE' is not defined\n1 failed in 0.11s\nexit code: 1",
            };
          }
          // pytest #4: GREEN!
          return {
            output: "stdout:\n10 passed in 0.15s\nexit code: 0 (success)",
          };
        },
      });

      let round = 0;
      let pendingSuppress = false;
      const suppressedOnRound = {};

      agent.provider = {
        suppressThinkingForNextRequest() {
          pendingSuppress = true;
        },
        resetOneShots() {
          pendingSuppress = false;
        },
        chatTools: async () => {
          round++;
          suppressedOnRound[round] = pendingSuppress;
          pendingSuppress = false;

          if (round === 1) {
            // Build-phase read before any failure
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r1", name: "read", args: { path: appPath } }],
            };
          }
          if (round === 2) {
            // pytest #1 -> FAILS with E1 (403 AssertionError)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r2", name: "bash", args: { command: "python -m pytest test_users.py -q" } }],
            };
          }
          if (round === 3) {
            // Round 3 = 1st diagnostic round for E1 (thinking MUST be ENABLED!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r3", name: "read", args: { path: testPath } }],
            };
          }
          if (round === 4) {
            // Round 4 = edit after diagnostic round (thinking MUST be SUPPRESSED!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "r4", name: "edit", args: { path: appPath, oldString: "return 403", newString: "return 403  # retry" } },
              ],
            };
          }
          if (round === 5) {
            // Round 5 = pytest #2 -> STILL FAILS with SAME E1 (thinking MUST be SUPPRESSED!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r5", name: "bash", args: { command: "python -m pytest test_users.py -v" } }],
            };
          }
          if (round === 6) {
            // Round 6 = edit after repeated E1 (thinking MUST STILL be SUPPRESSED!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "r6", name: "edit", args: { path: appPath, oldString: "return 403  # retry", newString: "return CREATED_CODE" } },
              ],
            };
          }
          if (round === 7) {
            // Round 7 = pytest #3 -> FAILS with NEW error E2 (NameError!) (R7 itself still suppressed)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r7", name: "bash", args: { command: "python -m pytest test_users.py -q" } }],
            };
          }
          if (round === 8) {
            // Round 8 = right after NEW error (NameError) -> thinking MUST IMMEDIATELY RE-ENABLE!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "r8", name: "edit", args: { path: appPath, oldString: "return CREATED_CODE", newString: "return 201" } },
              ],
            };
          }
          if (round === 9) {
            // Round 9 = pytest #4 -> PASSES (GREEN!) (R9 itself suppressed after E2 diag round)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r9", name: "bash", args: { command: "python -m pytest test_users.py -q" } }],
            };
          }
          // Round 10 = Post-GREEN -> thinking MUST IMMEDIATELY RETURN (suppressed === false)!
          return { content: "All 10 tests pass.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Fix app.py so test_users.py passes");

      assert(
        suppressedOnRound[2] === false,
        `pkg22a [agent-build]: before any failure, round 2 keeps thinking ENABLED (got=${suppressedOnRound[2]})`,
      );
      assert(
        suppressedOnRound[3] === false,
        `pkg22a [agent-opt1-diag]: after 1st pytest failure (403), round 3 gets 1 diagnostic round with thinking ENABLED (got=${suppressedOnRound[3]})`,
      );
      assert(
        suppressedOnRound[4] === true && suppressedOnRound[5] === true && suppressedOnRound[6] === true && suppressedOnRound[7] === true,
        `pkg22a [agent-opt1-suppress]: after 1 diagnostic round, remaining Red-Phase rounds R4-R7 have thinking SUPPRESSED (map=${JSON.stringify(suppressedOnRound)})`,
      );
      assert(
        suppressedOnRound[8] === false,
        `pkg22a [agent-pos1-new-error]: when NEW undiagnosed error (NameError) appears at R7, round 8 IMMEDIATELY re-enables thinking (got=${suppressedOnRound[8]}, map=${JSON.stringify(suppressedOnRound)})`,
      );
      assert(
        suppressedOnRound[9] === true,
        `pkg22a [agent-pos1-resuppress]: after NameError's 1 diagnostic round (R8), round 9 suppresses thinking again (got=${suppressedOnRound[9]})`,
      );
      assert(
        suppressedOnRound[10] === false,
        `pkg22a [agent-pos2-post-green]: immediately after pytest turns GREEN at R9, round 10 restores thinking (got=${suppressedOnRound[10]}, map=${JSON.stringify(suppressedOnRound)})`,
      );
    }

    /* ── 3) Regression: simple Build-Phase write turn with adaptiveThinking=false keeps 0 suppressions ── */
    {
      const caseDir = path.join(ws, "regression-build");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, adaptiveThinking: false }, ui);
      let suppressCalls = 0;
      let round = 0;
      agent.provider = {
        suppressThinkingForNextRequest() {
          suppressCalls++;
        },
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w1", name: "write", args: { path: path.join(caseDir, "hello.py"), content: "x = 1\n" } }],
            };
          }
          return { content: "Created hello.py.", finishReason: "stop", toolCalls: [] };
        },
      };
      await agent.run("Create hello.py");
      assert(
        suppressCalls === 0,
        `pkg22a [regression-build-only]: pure Build-Phase write turn with adaptiveThinking=false has 0 suppressCalls (got=${suppressCalls})`,
      );
    }
  } finally {
    setWorkspace(prev);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nPackage 22 Phase A: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
