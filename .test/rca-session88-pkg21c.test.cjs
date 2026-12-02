/* Package 21 Phase C (TDD RED -> GREEN):
 * Deep RCA fixes for:
 *  1) Post-GREEN routine `plan` thinking latency (team_tracker_final live session:
 *     after 22/22 pytest passed, routine `plan` rounds ran full 24s-28s <think> chains
 *     because Package 17-C only suppressed thinking on `isRoutineBrowserRound`).
 *  2) Red-card failure preview showing `PytestDeprecationWarning` instead of real
 *     `FAILED` / `AssertionError` when input begins with `<mresult tool="bash">`
 *     (evidence.ts `previewHeadClean` broke on line 0 `<mresult tool="bash">`).
 *
 * Tests:
 *  1. Post-GREEN routine `plan` thinking suppression:
 *     - Failing `pytest` keeps thinking ENABLED for diagnosis (regression guard).
 *     - After `pytest` passes (`verifiedExecutionSuccess`), routine `plan` rounds
 *       (without any `browser_*` tool) arm `suppressThinkingForNextRequest()` for the
 *       next round, including consecutive post-GREEN `plan` rounds.
 *  2. Regression guard: pre-GREEN `plan` and `pytest` diagnostic rounds NEVER suppress
 *     thinking when `adaptiveThinking: false`.
 *  3. `buildBashOutputPreview` with `<mresult tool="bash">` + `PytestDeprecationWarning`:
 *     - Both long (>600 chars) and short (<=600 chars) outputs strip `<mresult tool="bash">`
 *       and `PytestDeprecationWarning` boilerplate and surface real `FAILED` / `AssertionError`.
 *  4. Regression guard: `buildBashOutputPreview` continues to handle plain `stdout:` warning
 *     blocks and ordinary tracebacks cleanly.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const { buildBashOutputPreview } = require("../dist/agent/evidence.js");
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
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg21c-"));
  setWorkspace(ws);

  try {
    /* ── 1 & 2) Post-GREEN routine `plan` rounds suppress thinking; pre-GREEN & pytest RED keep thinking ON ── */
    {
      const caseDir = path.join(ws, "case1");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const appPath = path.join(caseDir, "app.py");
      const testPath = path.join(caseDir, "test_app.py");
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, adaptiveThinking: false }, ui);

      let pytestCalls = 0;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => {
          pytestCalls++;
          if (pytestCalls === 1) {
            return {
              output: "stdout:\nFAILED test_app.py::test_ok - AssertionError: assert False\n1 failed in 0.2s\nexit code: 1",
            };
          }
          return {
            output: "stdout:\n22 passed in 0.4s\nexit code: 0 (success)",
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
            // Pre-GREEN initial plan + writes
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p1",
                  name: "plan",
                  args: { objective: "Build App", files: "app.py: pending\ntest_app.py: pending", next_step: "Write code" },
                },
                { id: "w1", name: "write", args: { path: appPath, content: "def ok():\n    return False\n" } },
                { id: "w2", name: "write", args: { path: testPath, content: "from app import ok\ndef test_ok():\n    assert ok() is True\n" } },
              ],
            };
          }
          if (round === 2) {
            // Run pytest -> FAILS (RED)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          if (round === 3) {
            // Fix app.py
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "e1", name: "edit", args: { path: appPath, oldString: "return False", newString: "return True" } },
              ],
            };
          }
          if (round === 4) {
            // Run pytest -> PASSES (GREEN)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b2", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          if (round === 5) {
            // Post-GREEN routine `plan` update #1 (NO browser tools!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p2",
                  name: "plan",
                  args: {
                    objective: "Build App",
                    files: "app.py: done\ntest_app.py: done",
                    next_step: "Prepare final summary",
                    open_issue: "",
                  },
                },
              ],
            };
          }
          if (round === 6) {
            // Post-GREEN routine `plan` update #2 (consecutive post-GREEN plan)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p3",
                  name: "plan",
                  args: {
                    objective: "Build App",
                    files: "app.py: done\ntest_app.py: done",
                    next_step: "All planned files verified",
                    open_issue: "",
                  },
                },
              ],
            };
          }
          return { content: "All 22 tests pass. Complete.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build app.py and test_app.py and run pytest");

      assert(
        suppressedOnRound[2] === false,
        `pkg21c [regression]: pre-GREEN initial plan+write keeps thinking ENABLED on round 2 (suppressed=${suppressedOnRound[2]})`,
      );
      assert(
        suppressedOnRound[3] === false,
        `pkg21c [regression]: after failing pytest, round 3 diagnostic edit keeps thinking ENABLED (suppressed=${suppressedOnRound[3]})`,
      );
      assert(
        suppressedOnRound[4] === true,
        `pkg21c [pkg22a red-phase]: after round 3 diagnostic edit, round 4 suppresses thinking while still in Red Phase (suppressed=${suppressedOnRound[4]})`,
      );
      assert(
        suppressedOnRound[6] === true,
        `pkg21c [post-GREEN plan 1]: after post-GREEN plan round 5, round 6 suppresses thinking (suppressed=${suppressedOnRound[6]}, map=${JSON.stringify(suppressedOnRound)})`,
      );
      assert(
        suppressedOnRound[7] === true,
        `pkg21c [post-GREEN plan 2]: consecutive post-GREEN plan round 6 keeps round 7 thinking suppressed (suppressed=${suppressedOnRound[7]}, map=${JSON.stringify(suppressedOnRound)})`,
      );
    }

    /* ── 3) evidence.ts buildBashOutputPreview skips `<mresult tool="bash">` + PytestDeprecationWarning ── */
    {
      const shortWrapped = [
        '<mresult tool="bash">',
        "stdout:",
        'C:\\Users\\Dev\\AppData\\Local\\Programs\\Python\\Python312\\Lib\\site-packages\\pytest_asyncio\\plugin.py:208: PytestDeprecationWarning: The configuration option "asyncio_default_fixture_loop_scope" is unset.',
        "The event loop scope for asynchronous fixtures will default to the fixture caching scope.",
        "FAILED tests/test_tasks.py::test_create_task - AssertionError: assert 403 == 201",
        "1 failed, 21 passed in 1.2s",
        "exit code: 1",
        "</mresult>",
      ].join("\n");

      const prevShort = buildBashOutputPreview(shortWrapped);
      assert(
        !/PytestDeprecationWarning|<mresult/i.test(prevShort.slice(0, 120)) &&
          /FAILED tests\/test_tasks\.py::test_create_task/i.test(prevShort),
        `pkg21c [mresult-short]: short <mresult> output skips PytestDeprecationWarning and surfaces real FAILED line (got ${JSON.stringify(prevShort.slice(0, 180))})`,
      );

      const longWrapped = [
        '<mresult tool="bash">',
        "stdout:",
        'C:\\Users\\Dev\\AppData\\Local\\Programs\\Python\\Python312\\Lib\\site-packages\\pytest_asyncio\\plugin.py:208: PytestDeprecationWarning: The configuration option "asyncio_default_fixture_loop_scope" is unset.',
        "The event loop scope for asynchronous fixtures will default to the fixture caching scope.",
        "Future versions of pytest-asyncio will default the loop scope for asynchronous fixtures to function scope.",
        "Set the default fixture loop scope explicitly in order to avoid unexpected behavior in the future.",
        "Valid fixture loop scopes are: function, class, module, package, session",
        "  warnings.warn(PytestDeprecationWarning(_DEFAULT_FIXTURE_LOOP_SCOPE_UNSET))",
        "FAILED tests/test_tasks.py::test_create_task - AssertionError: assert 403 == 201",
        "E       assert 403 == 201",
        "E        +  where 403 = <Response [403 Forbidden]>.status_code",
        "=".repeat(60) + " short test summary info " + "=".repeat(60),
        "x".repeat(450),
        "1 failed, 21 passed in 1.2s",
        "exit code: 1",
        "</mresult>",
      ].join("\n");

      const prevLong = buildBashOutputPreview(longWrapped);
      assert(
        !/PytestDeprecationWarning|<mresult/i.test(prevLong.slice(0, 120)) &&
          /FAILED tests\/test_tasks\.py::test_create_task/i.test(prevLong.slice(0, 200)),
        `pkg21c [mresult-long]: long <mresult> output skips PytestDeprecationWarning and leads with real FAILED/AssertionError (got ${JSON.stringify(prevLong.slice(0, 180))})`,
      );
    }

    /* ── 4) Regression: plain warning output & ordinary traceback still behave cleanly ── */
    {
      const plainWarning = [
        "stdout:",
        'plugin.py:208: PytestDeprecationWarning: The configuration option "asyncio_default_fixture_loop_scope" is unset.',
        "AssertionError: expected 200 got 500",
        "1 failed in 0.4s",
      ].join("\n");
      const prevPlain = buildBashOutputPreview(plainWarning);
      assert(
        !/PytestDeprecationWarning/i.test(prevPlain) && /AssertionError: expected 200 got 500/i.test(prevPlain),
        `pkg21c [regression-plain-warn]: plain stdout warning still strips PytestDeprecationWarning (got ${JSON.stringify(prevPlain)})`,
      );

      const normalErr = 'Traceback (most recent call last):\n  File "app.py", line 5\nValueError: bad input\nexit code: 1';
      const prevNormal = buildBashOutputPreview(normalErr);
      assert(
        prevNormal.includes("ValueError: bad input") && prevNormal.includes("Traceback"),
        `pkg21c [regression-normal]: normal traceback passes through intact (got ${JSON.stringify(prevNormal)})`,
      );
    }
  } finally {
    setWorkspace(prev);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nPackage 21 Phase C: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
