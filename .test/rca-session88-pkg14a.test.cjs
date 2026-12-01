/* Package 14 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for False Positive `task completed` with pending/unverified Task Plan files
 * (Neural Network Studio session: `neural_network_studio/models.py: pending` -> 6/7 `task completed`)
 *
 * Tests:
 *  1. taskplan.ts: recognizes `skipped` / `removed` as terminal statuses via isSkippedOrRemovedStatus + isTerminalDoneStatus.
 *  2. Exact False-Positive reproduction: planned file `models.py` left `pending` -> Completion Gate blocks
 *     premature completion (max 2 nudges) and ends honestly as `turnOutcome === "unverified"` (NEVER `"completed"`).
 *  3. Unverified `created`/`edited` file after verification ran -> Completion Gate blocks until re-verified.
 *  4. MANDATORY CONDITION 1 (Positive Test — Intentional Consolidation, NO Infinite Loop):
 *     Model plans optional `models.py`, consolidates into `engine.py`, explicitly marks `models.py: skipped`
 *     (and also tests `removed`) in `plan` -> accepted (not clamped to pending), Completion Gate allows
 *     `turnOutcome === "completed"` on first try with 0 nudges and `nextStep === "All planned files verified"`.
 *  5. Integrity Guard (Negative Test): if the USER explicitly requested `models.py` in their prompt,
 *     the model CANNOT dodge it by marking `models.py: skipped` or dropping it from `plan` -> stays `pending`
 *     and Completion Gate blocks `task completed` (`turnOutcome === "unverified"`).
 *  6. Revised-plan ghost-entry pruning (exact [1] -> [19] trace flow): dropping a never-written optional
 *     `pending` file (not named in user prompt) in a revised multi-file plan removes the ghost entry so
 *     Task Plan reaches 100% verified cleanly.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const taskplan = require("../dist/agent/taskplan.js");
const { Agent } = require("../dist/agent/agent.js");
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
  maxIterations: 25,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg14a-"));
  setWorkspace(ws);

  try {
    /* ── 1) taskplan.ts pure parsing of skipped / removed statuses ── */
    {
      const entries = taskplan.parseCanonicalPlanFiles(
        "neural_network_studio/engine.py: verified\nneural_network_studio/models.py: skipped\nold_helper.py: removed",
      );
      const models = entries.find((e) => e.key.endsWith("models.py"));
      const oldH = entries.find((e) => e.key.endsWith("old_helper.py"));
      assert(
        models && models.status === "skipped",
        `taskplan canonicalizes 'skipped' status (got ${models ? models.status : "missing"})`,
      );
      assert(
        oldH && oldH.status === "removed",
        `taskplan canonicalizes 'removed' status (got ${oldH ? oldH.status : "missing"})`,
      );
      assert(
        typeof taskplan.isSkippedOrRemovedStatus === "function" &&
          taskplan.isSkippedOrRemovedStatus("skipped") &&
          taskplan.isSkippedOrRemovedStatus("removed") &&
          !taskplan.isSkippedOrRemovedStatus("pending"),
        "taskplan exports isSkippedOrRemovedStatus()",
      );
      assert(
        taskplan.isTerminalDoneStatus("skipped") && taskplan.isTerminalDoneStatus("removed"),
        "isTerminalDoneStatus treats explicit skipped/removed as resolved terminal states",
      );
    }

    /* ── 2) False-Positive reproduction: planned models.py left pending -> NEVER task completed! ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n29 passed in 0.8s\nexit code: 0 (success)" }),
      });

      const enginePath = path.join(ws, "case2", "engine.py");
      const testPath = path.join(ws, "case2", "tests", "test_engine.py");
      let round = 0;
      let sawPlanIncompleteNudge = false;

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (msgs.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("[task plan incomplete]"))) {
            sawPlanIncompleteNudge = true;
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p1",
                  name: "plan",
                  args: {
                    objective: "Build NN Studio",
                    files: "case2/engine.py: pending, case2/models.py: pending, case2/tests/test_engine.py: pending",
                    next_step: "Create files",
                  },
                },
                { id: "w1", name: "write", args: { path: enginePath, content: "class Net: pass\n" } },
                { id: "w2", name: "write", args: { path: testPath, content: "def test_net(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest case2/tests/test_engine.py -q" } }],
            };
          }
          // Model tries to finish while case2/models.py is still pending!
          return {
            content: `All 29 tests pass, task complete (attempt ${round}).`,
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Build Neural Network Studio engine and tests and run pytest");
      assert(
        sawPlanIncompleteNudge === true,
        "pkg14a: Completion Gate intercepts conclusion when models.py is still pending ([task plan incomplete])",
      );
      assert(
        agent.turnOutcome === "unverified",
        `pkg14a: ignoring pending models.py NEVER yields task completed — ends unverified (got ${agent.turnOutcome})`,
      );
      assert(
        ui.warns.some((w) => /Task Plan.*incomplete/i.test(w) && /models\.py/i.test(w)),
        `pkg14a: warning names missing models.py (warns=${JSON.stringify(ui.warns)})`,
      );
    }

    /* ── 3) Unverified created file after green pytest -> Completion Gate blocks ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n5 passed in 0.2s\nexit code: 0 (success)" }),
      });

      const aPath = path.join(ws, "case3", "a.py");
      const testPath = path.join(ws, "case3", "test_a.py");
      const extraPath = path.join(ws, "case3", "extra.py");
      let round = 0;

      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "p1", name: "plan", args: { objective: "Build A", files: "case3/a.py: pending, case3/test_a.py: pending", next_step: "Write" } },
                { id: "w1", name: "write", args: { path: aPath, content: "x = 1\n" } },
                { id: "w2", name: "write", args: { path: testPath, content: "def test_x(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest case3/test_a.py -q" } }],
            };
          }
          if (round === 3) {
            // Create a new file AFTER pytest without re-verifying!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w3", name: "write", args: { path: extraPath, content: "y = 2\n" } }],
            };
          }
          return { content: `Done after creating extra.py (attempt ${round}).`, finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build case3 and run pytest");
      assert(
        agent.turnOutcome === "unverified" && ui.warns.some((w) => /Task Plan.*incomplete/i.test(w) && /extra\.py/i.test(w)),
        `pkg14a: newly created unverified file after pytest blocks task completed (outcome=${agent.turnOutcome}, warns=${JSON.stringify(ui.warns)})`,
      );
    }

    /* ── 4) MANDATORY CONDITION 1 (Positive Test): consolidated file marked `skipped`/`removed` -> completed, 0 loops! ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n29 passed in 0.6s\nexit code: 0 (success)" }),
      });

      const enginePath = path.join(ws, "case4", "engine.py");
      const testPath = path.join(ws, "case4", "tests", "test_engine.py");
      let round = 0;

      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p1",
                  name: "plan",
                  args: {
                    objective: "Build NN Studio",
                    files: "case4/engine.py: pending, case4/models.py: pending, case4/old.py: pending, case4/tests/test_engine.py: pending",
                    next_step: "Create files",
                  },
                },
                { id: "w1", name: "write", args: { path: enginePath, content: "class Net:\n    def save(self): pass\n" } },
                { id: "w2", name: "write", args: { path: testPath, content: "def test_net(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            // Model intentionally consolidated models.py into engine.py and marks models.py: skipped, old.py: removed
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p2",
                  name: "plan",
                  args: {
                    files: "case4/engine.py: created, case4/models.py: skipped, case4/old.py: removed, case4/tests/test_engine.py: created",
                    next_step: "Run pytest",
                  },
                },
                { id: "b1", name: "bash", args: { command: "python -m pytest case4/tests/test_engine.py -q" } },
              ],
            };
          }
          return { content: "All 29 tests passed. models.py consolidated into engine.py.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build Neural Network Studio engine and tests and run pytest");
      assert(
        round === 3 && agent.turnOutcome === "completed",
        `MANDATORY POSITIVE: skipped/removed consolidated files finish completed in 3 rounds with ZERO nudges/loops (rounds=${round}, outcome=${agent.turnOutcome})`,
      );
      assert(
        !ui.warns.some((w) => /Task Plan.*incomplete/i.test(w)),
        `MANDATORY POSITIVE: no false Task Plan incomplete warning when skipped/removed (warns=${JSON.stringify(ui.warns)})`,
      );
      assert(
        agent.getTaskState()?.nextStep === "All planned files verified",
        `MANDATORY POSITIVE: nextStep advances cleanly to All planned files verified (got ${agent.getTaskState()?.nextStep})`,
      );
    }

    /* ── 5) Integrity Guard (Negative Test): cannot skip a file EXPLICITLY requested by the user ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n10 passed in 0.3s\nexit code: 0 (success)" }),
      });

      const enginePath = path.join(ws, "case5", "engine.py");
      const testPath = path.join(ws, "case5", "test_engine.py");
      let round = 0;

      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "p1", name: "plan", args: { objective: "Build app", files: "case5/engine.py: pending, case5/models.py: pending, case5/test_engine.py: pending", next_step: "Write" } },
                { id: "w1", name: "write", args: { path: enginePath, content: "class Net: pass\n" } },
                { id: "w2", name: "write", args: { path: testPath, content: "def test_ok(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            // Model tries to dodge user-requested models.py by marking it skipped!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "p2", name: "plan", args: { files: "case5/engine.py: created, case5/models.py: skipped, case5/test_engine.py: created" } },
                { id: "b1", name: "bash", args: { command: "python -m pytest case5/test_engine.py -q" } },
              ],
            };
          }
          return { content: `Done (attempt ${round}).`, finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Create engine.py, models.py, and test_engine.py and run pytest");
      assert(
        agent.turnOutcome === "unverified",
        `INTEGRITY GUARD: cannot dodge explicitly user-requested models.py via skipped (got ${agent.turnOutcome})`,
      );
    }

    /* ── 6) Revised multi-file plan drops optional unrequested pending ghost entry (exact [1]->[19] flow) ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n29 passed in 0.5s\nexit code: 0 (success)" }),
      });

      const enginePath = path.join(ws, "case6", "engine.py");
      const testPath = path.join(ws, "case6", "tests", "test_engine.py");
      let round = 0;

      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p1",
                  name: "plan",
                  args: {
                    objective: "Build NN Studio",
                    files: "case6/engine.py: pending, case6/models.py: pending, case6/tests/test_engine.py: pending",
                    next_step: "Create files",
                  },
                },
                { id: "w1", name: "write", args: { path: enginePath, content: "class Net: pass\n" } },
                { id: "w2", name: "write", args: { path: testPath, content: "def test_net(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            // Exact [19] behavior: revised plan omits self-invented optional models.py
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p2",
                  name: "plan",
                  args: {
                    files: "case6/engine.py: created\ncase6/tests/test_engine.py: created",
                    next_step: "Run pytest",
                  },
                },
                { id: "b1", name: "bash", args: { command: "python -m pytest case6/tests/test_engine.py -q" } },
              ],
            };
          }
          return { content: "All 29 tests passed.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build Neural Network Studio engine and tests and run pytest");
      const filesStr = agent.getTaskState()?.files || "";
      assert(
        !filesStr.includes("models.py") && agent.turnOutcome === "completed",
        `pkg14a: revised plan cleanly prunes unrequested pending ghost entry models.py (outcome=${agent.turnOutcome}, files=${filesStr.replace(/\n/g, ", ")})`,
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

  console.log(`\nrca-session88-pkg14a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
