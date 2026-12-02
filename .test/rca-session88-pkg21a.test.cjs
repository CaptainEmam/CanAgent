/* Package 21 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for Resumed-Turn Task Plan Deadlock (`2/18` stuck despite `22/22` tests passing)
 * & Silent `plan` Status Downgrade + Contradictory `next_step` (team_tracker_final live session).
 *
 * Tests:
 *  1. MANDATORY POSITIVE TEST (18-file Resumed Turn):
 *     Turn 1 creates all 18 project files and fails verification.
 *     Turn 2 ("Continue from where you stopped...") edits ONLY 2 files
 *     (`tests/test_tasks.py` and `app/routers/projects.py` -> filesWrittenTurn.size === 2)
 *     and runs broad `python -m pytest -q` (`22 passed`).
 *     -> ALL 18/18 files MUST be promoted to `done` (NOT stuck at 2/18!),
 *        nextStep becomes "All planned files verified", and turn completes cleanly
 *        with `turnOutcome === "completed"` and 0 Task Plan Completion Gate blocks.
 *  2. TRANSPARENCY & HONESTY TEST (`plan` downgrade + contradictory `next_step`):
 *     When the model calls `plan` claiming `: done` on unverified files AND sets
 *     `next_step: "Task complete 22 out of 22 tests pass"`:
 *     - Integrity guard still keeps those files as `created` (no regression).
 *     - The `plan` tool result MUST explicitly disclose the downgraded/unverified files
 *       (never a silent `"task state updated (objective and next step recorded)."`).
 *     - `taskState.nextStep` MUST NOT store the contradictory completion claim while
 *       planned files remain incomplete.
 *  3. REGRESSION GUARD 1 (Never promote unwritten `pending` files on `ranBroadSuite`):
 *     A planned file that was NEVER created (`pending`, not in `sessionFiles`) MUST stay
 *     `pending` even when `ranBroadSuite` passes.
 *  4. REGRESSION GUARD 2 (Narrow single-file pytest does NOT promote untouched prior-turn files):
 *     Running `python -m pytest tests/test_one.py` (`ranBroadSuite === false`) only promotes
 *     current-turn / executed files, NOT unrelated prior-turn `created` files.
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
    planSnapshots: [],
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
    taskPlanUpdated(s) {
      this.planSnapshots.push({ ...s });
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

const EIGHTEEN_FILES = [
  "requirements.txt",
  "app/__init__.py",
  "app/config.py",
  "app/database.py",
  "app/models.py",
  "app/schemas.py",
  "app/auth.py",
  "app/main.py",
  "app/routers/auth.py",
  "app/routers/projects.py",
  "app/routers/tasks.py",
  "tests/conftest.py",
  "tests/test_auth.py",
  "tests/test_projects.py",
  "tests/test_tasks.py",
  "frontend/index.html",
  "frontend/app.js",
  "frontend/style.css",
];

function countDone(filesStr) {
  const entries = taskplan.parseCanonicalPlanFiles(filesStr || "", getCwd());
  const done = entries.filter((e) => taskplan.isTerminalDoneStatus(e.status)).length;
  return { done, total: entries.length, entries };
}

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg21a-"));
  setWorkspace(ws);

  try {
    /* ── 1) MANDATORY POSITIVE TEST: 18-file Resumed Turn reaches 18/18 (NOT 2/18) on ranBroadSuite ── */
    {
      const caseDir = path.join(ws, "case1");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let bashCalls = 0;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => {
          bashCalls++;
          if (bashCalls === 1) {
            // Turn 1 fails verification so all 18 files remain `created`
            return {
              output: "stdout:\nFAILED tests/test_tasks.py::test_create_task\n1 failed, 21 passed in 1.1s\nexit code: 1",
            };
          }
          // Turn 2 (resumed) passes full broad suite: 22/22 passed!
          return {
            output: "stdout:\n22 passed in 1.2s\nexit code: 0 (success)",
          };
        },
      });

      // Turn 1: plan + create all 18 files (2 writes per round, respecting per-round cap), run pytest (1 failed), stop
      let t1Round = 0;
      const writeBatches = [];
      for (let i = 0; i < EIGHTEEN_FILES.length; i += 2) {
        writeBatches.push(EIGHTEEN_FILES.slice(i, i + 2));
      }
      agent.provider = {
        chatTools: async () => {
          t1Round++;
          if (t1Round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p1",
                  name: "plan",
                  args: {
                    objective: "Build Project & Task Management System with Roles",
                    files: EIGHTEEN_FILES.map((f) => `${f}: pending`).join("\n"),
                    next_step: "Create project files",
                  },
                },
              ],
            };
          }
          const batchIdx = t1Round - 2;
          if (batchIdx >= 0 && batchIdx < writeBatches.length) {
            const batch = writeBatches[batchIdx];
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: batch.map((f, j) => {
                const idx = batchIdx * 2 + j;
                return {
                  id: `w${idx}`,
                  name: "write",
                  args: {
                    path: path.join(caseDir, f),
                    content: f.endsWith(".py") ? `# ${f}\nVAL = ${idx}\n` : `/* ${f} */\n`,
                  },
                };
              }),
            };
          }
          if (batchIdx === writeBatches.length) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          return { content: "Stopped after failure.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build Project & Task Management System with Roles and run pytest");
      const afterT1 = countDone(agent.taskState?.files);
      const nonPendingT1 = afterT1.entries.filter((e) => e.status === "created" || e.status === "test-RED").length;
      assert(
        afterT1.total === 18 && afterT1.done === 0 && nonPendingT1 === 18,
        `pkg21a [setup]: Turn 1 creates all 18 files and leaves 0/18 done after failed pytest (done=${afterT1.done}/${afterT1.total}, createdOrRed=${nonPendingT1})`,
      );

      // Turn 2 (Resumed turn — exact "Retry from where it stopped" flow):
      // Edits ONLY 2 files (tests/test_tasks.py & app/routers/projects.py), then runs broad pytest.
      let t2Round = 0;
      let sawCompletionBlocked = false;
      agent.provider = {
        chatTools: async (msgs) => {
          t2Round++;
          if (msgs.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("[task plan incomplete]"))) {
            sawCompletionBlocked = true;
          }
          if (t2Round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "e1",
                  name: "edit",
                  args: {
                    path: path.join(caseDir, "app/routers/projects.py"),
                    oldString: "VAL = 9",
                    newString: "VAL = 99",
                  },
                },
                {
                  id: "e2",
                  name: "edit",
                  args: {
                    path: path.join(caseDir, "tests/test_tasks.py"),
                    oldString: "VAL = 14",
                    newString: "VAL = 140",
                  },
                },
              ],
            };
          }
          if (t2Round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b2", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          return {
            content: "All 22 tests pass. Project & Task Management System is complete.",
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Continue from where you stopped and run pytest to verify.");
      const afterT2 = countDone(agent.taskState?.files);
      assert(
        afterT2.total === 18 && afterT2.done === 18,
        `pkg21a [POSITIVE]: resumed turn broad pytest promotes ALL 18/18 files to done (got ${afterT2.done}/${afterT2.total})`,
      );
      assert(
        sawCompletionBlocked === false && agent.turnOutcome === "completed",
        `pkg21a [POSITIVE]: resumed turn completes cleanly with 0 Task Plan blocks (blocked=${sawCompletionBlocked}, outcome=${agent.turnOutcome})`,
      );
      assert(
        agent.taskState?.nextStep === "All planned files verified",
        `pkg21a [POSITIVE]: nextStep updated honestly to 'All planned files verified' (got ${JSON.stringify(agent.taskState?.nextStep)})`,
      );
    }

    /* ── 2) TRANSPARENCY & HONESTY TEST: plan downgrade discloses reason & blocks contradictory next_step ── */
    {
      const caseDir = path.join(ws, "case2");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let round = 0;
      let planToolResult = "";
      let nextStepRightAfterPlan = "";

      agent.provider = {
        chatTools: async (msgs) => {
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
                    objective: "Build Case2 API",
                    files: "app.py: pending\ntest_app.py: pending",
                    next_step: "Write files",
                  },
                },
                { id: "w1", name: "write", args: { path: path.join(caseDir, "app.py"), content: "x = 1\n" } },
                { id: "w2", name: "write", args: { path: path.join(caseDir, "test_app.py"), content: "def test_x(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            // Model prematurely tries to mark both files done + claims "Task complete" WITHOUT running tests!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p2",
                  name: "plan",
                  args: {
                    objective: "Build Case2 API",
                    files: "app.py: done\ntest_app.py: done",
                    next_step: "Task complete 22 out of 22 tests pass",
                    open_issue: "",
                  },
                },
              ],
            };
          }
          // Capture the tool result returned for `p2` and taskState immediately after `p2`
          const toolMsg = [...msgs].reverse().find(
            (m) =>
              (m.role === "tool" && (m.tool_call_id === "p2" || m.toolCallId === "p2")) ||
              (m.role === "user" && typeof m.content === "string" && m.content.includes('<mresult tool="plan">')),
          );
          if (toolMsg && !planToolResult) planToolResult = String(toolMsg.content || "");
          if (!nextStepRightAfterPlan) nextStepRightAfterPlan = String(agent.taskState?.nextStep || "");
          return { content: "Stopping.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Create app.py and test_app.py and run pytest");
      const st = countDone(agent.taskState?.files);
      assert(
        st.done === 0 && st.entries.every((e) => e.status === "created"),
        `pkg21a [integrity]: unverified files remain 'created' after premature plan done (statuses=${JSON.stringify(st.entries.map((e) => `${e.path}:${e.status}`))})`,
      );
      assert(
        /kept|unverified|not yet verified|downgrad/i.test(planToolResult) && /app\.py/i.test(planToolResult),
        `pkg21a [transparency]: plan tool explicitly discloses downgraded files instead of silent success (got ${JSON.stringify(planToolResult)})`,
      );
      assert(
        !/task complete|22 out of 22/i.test(nextStepRightAfterPlan),
        `pkg21a [honesty]: nextStep rejects contradictory 'Task complete' claim while 0/2 verified (got ${JSON.stringify(nextStepRightAfterPlan)})`,
      );
    }

    /* ── 3) REGRESSION GUARD 1: unwritten `pending` file NEVER promoted on ranBroadSuite ── */
    {
      const caseDir = path.join(ws, "case3");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n5 passed in 0.2s\nexit code: 0 (success)" }),
      });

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
                    objective: "Build Case3",
                    files: "a.py: pending\ntest_a.py: pending\nmissing.py: pending",
                    next_step: "Write files",
                  },
                },
                { id: "w1", name: "write", args: { path: path.join(caseDir, "a.py"), content: "x = 1\n" } },
                { id: "w2", name: "write", args: { path: path.join(caseDir, "test_a.py"), content: "def test_x(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          return { content: "All done.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Create a.py, test_a.py, and missing.py and run pytest");
      const st = countDone(agent.taskState?.files);
      const missing = st.entries.find((e) => e.key.endsWith("missing.py"));
      assert(
        st.done === 2 && missing && missing.status === "pending",
        `pkg21a [regression]: unwritten pending file stays 'pending' on ranBroadSuite (done=${st.done}/${st.total}, missing=${missing?.status})`,
      );
    }

    /* ── 4) REGRESSION GUARD 2: narrow single-file pytest does NOT promote untouched prior-turn files ── */
    {
      const caseDir = path.join(ws, "case4");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let bashCalls = 0;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => {
          bashCalls++;
          if (bashCalls === 1) return { output: "stdout:\n1 failed\nexit code: 1" };
          return { output: "stdout:\n3 passed in 0.2s\nexit code: 0 (success)" };
        },
      });

      let t1 = 0;
      agent.provider = {
        chatTools: async () => {
          t1++;
          if (t1 === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "p1",
                  name: "plan",
                  args: {
                    objective: "Build Case4",
                    files: "mod_a.py: pending\nmod_b.py: pending\ntests/test_a.py: pending\ntests/test_b.py: pending",
                    next_step: "Write files",
                  },
                },
                { id: "w1", name: "write", args: { path: path.join(caseDir, "mod_a.py"), content: "A = 1\n" } },
                { id: "w2", name: "write", args: { path: path.join(caseDir, "mod_b.py"), content: "B = 1\n" } },
              ],
            };
          }
          if (t1 === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "w3", name: "write", args: { path: path.join(caseDir, "tests/test_a.py"), content: "from mod_a import A\ndef test_a():\n    assert A > 0\n" } },
                { id: "w4", name: "write", args: { path: path.join(caseDir, "tests/test_b.py"), content: "from mod_b import B\ndef test_b():\n    assert B > 0\n" } },
              ],
            };
          }
          if (t1 === 3) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          return { content: "Failed.", finishReason: "stop", toolCalls: [] };
        },
      };
      await agent.run("Build Case4 and run pytest");

      // Turn 2: edit ONLY mod_a.py and run NARROW `python -m pytest tests/test_a.py` (NOT broad suite!)
      let t2 = 0;
      agent.provider = {
        chatTools: async () => {
          t2++;
          if (t2 === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "e1",
                  name: "edit",
                  args: { path: path.join(caseDir, "mod_a.py"), oldString: "A = 1", newString: "A = 2" },
                },
              ],
            };
          }
          if (t2 === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b2", name: "bash", args: { command: "python -m pytest tests/test_a.py -q" } }],
            };
          }
          return { content: "Done.", finishReason: "stop", toolCalls: [] };
        },
      };
      await agent.run("Continue from where you stopped and verify test_a.py");
      const st = countDone(agent.taskState?.files);
      const testB = st.entries.find((e) => e.key.endsWith("test_b.py"));
      assert(
        testB && testB.status === "created",
        `pkg21a [regression]: narrow single-file pytest does NOT falsely promote untouched test_b.py (got ${testB?.status}, done=${st.done}/${st.total})`,
      );
    }
  } finally {
    setWorkspace(prev);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nPackage 21 Phase A: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
