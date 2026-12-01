/* Package 14 Phase C (TDD RED -> GREEN):
 * Deep RCA fixes for Edit Hygiene & Churn Prevention
 * (Neural Network Studio session: 20:53:39 EDIT NO-OP + 20:54:08 5 consecutive edit rounds)
 *
 * Tests:
 *  1. Improved EDIT NO-OP message explicitly warns:
 *     "Your file was NOT modified — do NOT re-run pytest/tests on unchanged code"
 *  2. Exclude EDIT NO-OP from ChurnBreaker touched[]:
 *     5 consecutive EDIT NO-OP attempts across files while tests are failing MUST NOT
 *     trigger "5 consecutive edit rounds" or "3 consecutive failed rounds" churn warnings.
 *  3. Early Verification Nudge:
 *     When hadPriorFailure === true and the model performs 2 consecutive real edit rounds
 *     without running a test in between, a lightweight verification tip is injected.
 *     When hadPriorFailure === false (initial scaffolding), 2 edits do NOT emit the tip.
 *  4. ChurnBreaker Regression:
 *     3 genuine consecutive unverified edits on the same file under failing tests STILL
 *     trigger ChurnBreaker cleanly.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TOOLS } = require("../dist/tools/index.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

const editTool = TOOLS.find((t) => t.spec.name === "edit");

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
  maxIterations: 25,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg14c-"));
  setWorkspace(ws);

  try {
    /* ── 1) Improved EDIT NO-OP message explicitly forbids re-running tests on unchanged code ── */
    {
      const f = path.join(ws, "sample.py");
      fs.writeFileSync(f, "x = 1\ny = 2\n", "utf8");
      let errMsg = "";
      try {
        await editTool.run(
          { path: f, oldString: "x = 1", newString: "x = 1" },
          { cwd: ws, approve: async () => true },
        );
      } catch (e) {
        errMsg = e instanceof Error ? e.message : String(e);
      }
      assert(
        errMsg.includes("EDIT NO-OP:") &&
          /Your file was NOT modified — do NOT re-run pytest\/tests on unchanged code/i.test(errMsg),
        `pkg14c EDIT NO-OP message warns NOT to re-run pytest/tests on unchanged code (got: ${errMsg.slice(0, 160)})`,
      );
    }

    /* ── 2) 5 consecutive EDIT NO-OP attempts MUST NOT trigger ChurnBreaker warnings ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const aFile = path.join(ws, "noop_a.py");
      const bFile = path.join(ws, "noop_b.py");
      fs.writeFileSync(aFile, "a1 = 1\na2 = 2\na3 = 3\n", "utf8");
      fs.writeFileSync(bFile, "b1 = 1\nb2 = 2\n", "utf8");

      let passTests = false;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () =>
          passTests
            ? { output: "stdout:\n2 passed in 0.1s\nexit code: 0 (success)" }
            : { output: "stdout:\nFAILED test_noop.py::test_1 - AssertionError: 1 != 2\n1 failed in 0.1s\nexit code: 1 (failed)" },
      });

      const noopEdits = [
        { path: aFile, oldString: "a1 = 1", newString: "a1 = 1" },
        { path: bFile, oldString: "b1 = 1", newString: "b1 = 1" },
        { path: aFile, oldString: "a2 = 2", newString: "a2 = 2" },
        { path: bFile, oldString: "b2 = 2", newString: "b2 = 2" },
        { path: aFile, oldString: "a3 = 3", newString: "a3 = 3" },
      ];
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b0", name: "bash", args: { command: "python -m pytest test_noop.py -q" } }],
            };
          }
          if (round >= 2 && round <= 6) {
            const e = noopEdits[round - 2];
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `e${round}`, name: "edit", args: e }],
            };
          }
          if (round === 7) {
            passTests = true;
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "real1", name: "edit", args: { path: aFile, oldString: "a1 = 1", newString: "a1 = 2" } },
                { id: "b1", name: "bash", args: { command: "python -m pytest test_noop.py -q" } },
              ],
            };
          }
          return { content: "Fixed and verified.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Fix test_noop.py");
      assert(
        !ui.warns.some((w) => w.includes("5 consecutive edit rounds")),
        `pkg14c: 5 EDIT NO-OP attempts NEVER fire '5 consecutive edit rounds' (warns=${JSON.stringify(ui.warns)})`,
      );
      assert(
        !ui.warns.some((w) => w.includes("3 consecutive failed rounds")),
        `pkg14c: EDIT NO-OP attempts NEVER fire '3 consecutive failed rounds' (warns=${JSON.stringify(ui.warns)})`,
      );
    }

    /* ── 3) Early Verification Nudge at 2 consecutive real edits when hadPriorFailure === true ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const eng = path.join(ws, "early_engine.py");
      fs.writeFileSync(eng, "v = 1\nw = 1\n", "utf8");

      let passTests = false;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () =>
          passTests
            ? { output: "stdout:\n5 passed in 0.1s\nexit code: 0 (success)" }
            : { output: "stdout:\nFAILED test_e.py::test_v - AssertionError\n1 failed in 0.1s\nexit code: 1 (failed)" },
      });

      let round = 0;
      let sawTipAfterEdit1 = false;
      let sawTipAfterEdit2 = false;

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          const hasTip = msgs.some(
            (m) => typeof m.content === "string" && /2 consecutive unverified edits/i.test(m.content),
          );
          if (round === 3) sawTipAfterEdit1 = hasTip;
          if (round === 4) sawTipAfterEdit2 = hasTip;

          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b0", name: "bash", args: { command: "python -m pytest test_e.py -q" } }],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e1", name: "edit", args: { path: eng, oldString: "v = 1", newString: "v = 2" } }],
            };
          }
          if (round === 3) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e2", name: "edit", args: { path: eng, oldString: "w = 1", newString: "w = 2" } }],
            };
          }
          if (round === 4) {
            passTests = true;
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest test_e.py -q" } }],
            };
          }
          return { content: "Fixed and passed.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Fix test_e.py");
      assert(
        sawTipAfterEdit1 === false,
        "pkg14c early nudge: NOT emitted after only 1 edit round",
      );
      assert(
        sawTipAfterEdit2 === true,
        "pkg14c early nudge: lightweight verification tip injected after 2nd consecutive unverified edit while tests are failing",
      );
    }

    /* ── 3b) Negative check: initial scaffolding (hadPriorFailure === false) does NOT emit failing-tests tip ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const s1 = path.join(ws, "scaf1.py");
      const s2 = path.join(ws, "scaf2.py");
      fs.writeFileSync(s1, "x = 1\n", "utf8");
      fs.writeFileSync(s2, "y = 1\n", "utf8");

      let round = 0;
      let sawTip = false;
      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (msgs.some((m) => typeof m.content === "string" && /2 consecutive unverified edits/i.test(m.content))) {
            sawTip = true;
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e1", name: "edit", args: { path: s1, oldString: "x = 1", newString: "x = 2" } }],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e2", name: "edit", args: { path: s2, oldString: "y = 1", newString: "y = 2" } }],
            };
          }
          return { content: "Updated both files.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Update x and y in scaf1.py and scaf2.py");
      assert(
        sawTip === false,
        "pkg14c early nudge negative: NOT emitted when hadPriorFailure is false (no failing tests)",
      );
    }

    /* ── 4) ChurnBreaker Regression: 3 genuine consecutive failed edits STILL fire ChurnBreaker ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const regFile = path.join(ws, "churn_reg.py");
      fs.writeFileSync(regFile, "k = 0\n", "utf8");

      let passTests = false;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () =>
          passTests
            ? { output: "stdout:\n1 passed in 0.1s\nexit code: 0 (success)" }
            : { output: "stdout:\nFAILED test_reg.py::test_k - AssertionError\n1 failed in 0.1s\nexit code: 1 (failed)" },
      });

      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b0", name: "bash", args: { command: "python -m pytest test_reg.py -q" } }],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e1", name: "edit", args: { path: regFile, oldString: "k = 0", newString: "k = 1" } }],
            };
          }
          if (round === 3) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e2", name: "edit", args: { path: regFile, oldString: "k = 1", newString: "k = 2" } }],
            };
          }
          if (round === 4) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e3", name: "edit", args: { path: regFile, oldString: "k = 2", newString: "k = 3" } }],
            };
          }
          if (round === 5) {
            passTests = true;
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest test_reg.py -q" } }],
            };
          }
          return { content: "Tests pass.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Fix test_reg.py");
      assert(
        ui.warns.some((w) => w.includes("3 consecutive failed rounds on")),
        `pkg14c regression: 3 real consecutive unverified edits STILL trigger ChurnBreaker (warns=${JSON.stringify(ui.warns)})`,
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

  console.log(`\nrca-session88-pkg14c.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
