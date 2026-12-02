/* Package 17 Phase C (TDD RED -> GREEN):
 * Deep RCA fix for routine post-GREEN browser round latency (StagePass v3 live run:
 * after pytest failed once at 443s and returned to GREEN at 859s, all 25 subsequent
 * routine browser_click/browser_type/browser_snapshot rounds ran with full thinking
 * enabled at ~34.0s/round instead of ~5-10s/round).
 *
 * Tests:
 *  1. AdaptiveThinkingController: failureSeen stays sticky on ordinary clean rounds
 *     (backward compat with loop.test.cjs), BUT resets when explicit `verifiedGreen: true`
 *     confirms tests passed — allowing thinking suppression to resume on post-GREEN rounds.
 *  2. Full Agent diagnostic scenario (default config, adaptiveThinking=false):
 *     pytest FAILS (thinking stays ENABLED) -> edit -> pytest PASSES (GREEN) ->
 *     routine healthy browser_snapshot / browser_click arms `suppressThinkingForNextRequest()`
 *     for subsequent routine browser rounds (fast <20s execution instead of 34s thinking).
 *  3. Safety / Negative: When a post-GREEN browser_snapshot detects a real JS error
 *     (`[DOM HEALTH] ISSUES DETECTED`), thinking suppression is immediately NOT armed
 *     for the next diagnostic/fix round so full reasoning diagnoses the bug; once
 *     `[DOM HEALTH] OK` returns, suppression resumes.
 *  4. KV Prefix Stability across tool-type transition (pytest -> browser_navigate ->
 *     browser_snapshot -> browser_click): `buildRoundBase` preserves byte-identical
 *     prefix `base[0..prevLen-2]` across rounds so llama.cpp KV cache never thrashes.
 *  5. Regression: Simple `write` turn without GREEN verification or browser tools
 *     with `adaptiveThinking: false` keeps `suppressCalls === 0` (preserves loop.test.cjs).
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const { AdaptiveThinkingController, nextThinkingDecision, INITIAL_ADAPTIVE_STATE } = require("../dist/agent/adaptive-thinking.js");
const { buildRoundBase } = require("../dist/agent/round-context.js");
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
  maxIterations: 16,
  nativeTools: true,
  adaptiveThinking: false,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", browser: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg17c-"));
  setWorkspace(ws);

  try {
    /* ── 1) AdaptiveThinkingController: verifiedGreen clears sticky failureSeen ── */
    {
      const ctrl = new AdaptiveThinkingController();
      // Failure arms sticky failureSeen
      const d1 = ctrl.observeRound({ executedTools: true, roundHasFailure: true });
      assert(d1 === false && ctrl.debugState.failureSeen === true, "adaptive: red round enables thinking & sets failureSeen");
      // Ordinary clean round (no verifiedGreen) keeps failureSeen sticky (compat with loop.test.cjs)
      const d2 = ctrl.observeRound({ executedTools: true, roundHasFailure: false });
      assert(d2 === false && ctrl.debugState.failureSeen === true, "adaptive compat: ordinary clean round keeps failureSeen sticky");
      // Explicit GREEN verification (pytest PASS) clears failureSeen and suppresses thinking next round!
      const d3 = ctrl.observeRound({ executedTools: true, roundHasFailure: false, verifiedGreen: true });
      assert(
        d3 === true && ctrl.debugState.failureSeen === false,
        `adaptive post-GREEN: verifiedGreen clears failureSeen & suppresses next mechanical round (suppressNext=${d3}, failureSeen=${ctrl.debugState.failureSeen})`,
      );
      // Subsequent clean browser round stays suppressed
      const d4 = nextThinkingDecision(ctrl.debugState, { executedTools: true, roundHasFailure: false });
      assert(d4.suppressNext === true, `adaptive post-GREEN: following clean round remains suppressed (suppressNext=${d4.suppressNext})`);
    }

    /* ── 2 & 3) Full Agent diagnostic scenario: pytest RED -> GREEN -> browser OK (suppressed) -> DOM error (re-enabled) -> DOM OK (suppressed) ── */
    {
      const appPath = path.join(ws, "app.py");
      fs.writeFileSync(appPath, "def ok(): return False\n", "utf8");
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, adaptiveThinking: false }, ui);

      let pytestRun = 0;
      let snapRun = 0;
      agent.tools.set("bash", {
        spec: { name: "bash", description: "bash", parameters: {} },
        run: async () => {
          pytestRun++;
          if (pytestRun === 1) {
            return { output: "stdout:\nFAILED tests/test_app.py::test_ok - AssertionError\n1 failed in 0.10s\nexit code: 1" };
          }
          return { output: "stdout:\n12 passed in 0.14s\nexit code: 0 (success)" };
        },
      });
      agent.tools.set("browser_navigate", {
        spec: { name: "browser_navigate", description: "nav", parameters: {} },
        run: async () => ({ output: "navigated to http://127.0.0.1:8004/" }),
      });
      agent.tools.set("browser_snapshot", {
        spec: { name: "browser_snapshot", description: "snap", parameters: {} },
        run: async () => {
          snapRun++;
          if (snapRun === 2) {
            return {
              output:
                "page: StagePass\n[0] button \"Create\"\n\n[DOM HEALTH] ISSUES DETECTED:\n- JS/Console errors (1): TypeError: createEvent failed",
              meta: { domHealthOk: false },
            };
          }
          return {
            output: `page: StagePass (#${snapRun})\n[0] button "+ New Event"\n\n[DOM HEALTH] OK — 0 JS/console/network errors`,
            meta: { domHealthOk: true },
          };
        },
      });
      agent.tools.set("browser_click", {
        spec: { name: "browser_click", description: "click", parameters: {} },
        run: async () => ({ output: "clicked [0]" }),
      });

      const suppressedByRound = [];
      let pendingSuppressed = false;
      let round = 0;
      agent.provider = {
        suppressThinkingForNextRequest() {
          pendingSuppressed = true;
        },
        chatTools: async () => {
          round++;
          suppressedByRound.push({ round, suppressed: pendingSuppressed });
          pendingSuppressed = false;
          if (round === 1) {
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r1", name: "read", args: { path: "app.py" } }] };
          }
          if (round === 2) {
            // pytest FAILS (RED)
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r2", name: "bash", args: { command: "pytest -q" } }] };
          }
          if (round === 3) {
            // Fix code while RED (thinking MUST stay enabled!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r3", name: "edit", args: { path: "app.py", oldString: "return False", newString: "return True" } }],
            };
          }
          if (round === 4) {
            // pytest PASSES (GREEN!)
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r4", name: "bash", args: { command: "pytest -q" } }] };
          }
          if (round === 5) {
            // Post-GREEN browser_navigate
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r5", name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } }] };
          }
          if (round === 6) {
            // Post-GREEN browser_snapshot #1 -> [DOM HEALTH] OK
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r6", name: "browser_snapshot", args: {} }] };
          }
          if (round === 7) {
            // Routine post-GREEN browser_click -> MUST have thinking suppressed!
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r7", name: "browser_click", args: { ref: "0" } }] };
          }
          if (round === 8) {
            // browser_snapshot #2 -> [DOM HEALTH] ISSUES DETECTED (TypeError!)
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r8", name: "browser_snapshot", args: {} }] };
          }
          if (round === 9) {
            // Round right after DOM error -> thinking MUST be RE-ENABLED (suppressed === false)!
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r9", name: "browser_snapshot", args: {} }] };
          }
          if (round === 10) {
            // Round right after DOM recovered to OK -> thinking suppressed again!
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "r10", name: "browser_click", args: { ref: "0" } }] };
          }
          return { content: "All tests and browser checks verified.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Fix app.py, verify pytest, and test live browser UI");
      const at = (r) => suppressedByRound.find((x) => x.round === r)?.suppressed;

      assert(
        at(3) === false,
        `RED phase: thinking stays ENABLED right after pytest failure (round3.suppressed=${at(3)})`,
      );
      assert(
        at(6) === true && at(7) === true,
        `post-GREEN browser phase: thinking is SUPPRESSED on routine healthy browser_snapshot/browser_click rounds (round6=${at(6)}, round7=${at(7)})`,
      );
      assert(
        at(9) === false,
        `DOM error safety: thinking is IMMEDIATELY RE-ENABLED after [DOM HEALTH] ISSUES DETECTED (round9=${at(9)})`,
      );
      assert(
        at(10) === true,
        `post-recovery browser phase: thinking suppression resumes once [DOM HEALTH] OK returns (round10=${at(10)})`,
      );
    }

    /* ── 4) KV Prefix Stability across tool-type transitions (pytest -> browser_navigate -> snapshot -> click) ── */
    {
      const history = [
        { role: "system", content: "You are CanAgent." },
        { role: "user", content: "Test StagePass" },
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "bash", args: { command: "pytest -q" } }] },
        { role: "tool", tool_call_id: "c1", content: "12 passed in 0.14s\n[exit 0]" },
      ];
      const fit = async (h) => h;
      const b1 = await buildRoundBase({
        history,
        emergencyWindow: false,
        turnToolCalls: 1,
        sessionFiles: new Map([["app.py", "created"]]),
        taskState: { objective: "StagePass", files: "app.py: done", nextStep: "Verify UI", openIssue: "" },
        anchor: "[TASK STATE]\nnextStep: Verify UI",
        tokenBudget: 100_000,
        fitToBudget: fit,
      });

      history.push(
        { role: "assistant", content: "", toolCalls: [{ id: "c2", name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } }] },
        { role: "tool", tool_call_id: "c2", content: "navigated to http://127.0.0.1:8004/" },
      );
      const b2 = await buildRoundBase({
        history,
        emergencyWindow: false,
        turnToolCalls: 2,
        sessionFiles: new Map([["app.py", "created"]]),
        taskState: { objective: "StagePass", files: "app.py: done", nextStep: "Verify UI", openIssue: "" },
        anchor: "[TASK STATE]\nnextStep: Verify UI",
        tokenBudget: 100_000,
        fitToBudget: fit,
      });

      history.push(
        { role: "assistant", content: "", toolCalls: [{ id: "c3", name: "browser_snapshot", args: {} }] },
        { role: "tool", tool_call_id: "c3", content: "page: StagePass\n[0] button \"+ New Event\"\n\n[DOM HEALTH] OK" },
      );
      const b3 = await buildRoundBase({
        history,
        emergencyWindow: false,
        turnToolCalls: 3,
        sessionFiles: new Map([["app.py", "created"]]),
        taskState: { objective: "StagePass", files: "app.py: done", nextStep: "All planned files verified", openIssue: "" },
        anchor: "[TASK STATE]\nnextStep: All planned files verified",
        tokenBudget: 100_000,
        fitToBudget: fit,
      });

      const prefix12Same = JSON.stringify(b2.slice(0, b1.length - 1)) === JSON.stringify(b1.slice(0, b1.length - 1));
      const prefix23Same = JSON.stringify(b3.slice(0, b2.length - 1)) === JSON.stringify(b2.slice(0, b2.length - 1));
      assert(
        prefix12Same && prefix23Same,
        `KV prefix stability: base[0..prevLen-2] stays 100% byte-identical across pytest -> browser_navigate -> browser_snapshot transitions (p12=${prefix12Same}, p23=${prefix23Same})`,
      );
    }

    /* ── 5) Regression: simple write turn with adaptiveThinking=false keeps suppressCalls === 0 ── */
    {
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
              toolCalls: [{ id: "w1", name: "write", args: { path: "hello.txt", content: "hi\n" } }],
            };
          }
          return { content: "Done.", finishReason: "stop", toolCalls: [] };
        },
      };
      await agent.run("Write hello.txt and stop");
      assert(
        suppressCalls === 0,
        `regression (loop.test.cjs adaptive-wire a): simple write turn with adaptiveThinking=false has 0 suppressCalls (got=${suppressCalls})`,
      );
    }
  } finally {
    setWorkspace(prev);
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg17c.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
