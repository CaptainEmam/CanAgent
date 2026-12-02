/* Package 21 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for Infinite `plan` Tool Loop (team_tracker_final live session:
 * Phases 4..10 repeated identical `plan` calls 28+ times at 0.1s each with 1m 23s-1m 42s
 * reasoning per phase because `plan` returned early BEFORE `successSig` and had no PLAN NO-OP).
 *
 * Tests:
 *  1. PLAN NO-OP DETECTION:
 *     - Call 1 (initial plan): changes state -> returns normal `task state updated`.
 *     - Call 2 (identical plan, zero change to taskState): returns `PLAN NO-OP: task state is UNCHANGED...`.
 *     - Call 3 (genuinely updated plan): returns normal `task state updated` (NOT PLAN NO-OP).
 *  2. MANDATORY NEGATIVE TEST — `plan` CIRCUIT BREAKER (3 consecutive identical calls):
 *     - Calling `plan` 3 consecutive times with the same state:
 *       - Call 1 sets state (`task state updated`).
 *       - Call 2 warns `PLAN NO-OP: task state is UNCHANGED...`.
 *       - Call 3 is HARD-BLOCKED with `ERROR: PLAN LOOP BLOCKED`!
 *     - Also tests downgraded-to-unchanged loop (model repeatedly sending `done` on unverified
 *       files so effective `taskState` never changes) -> blocked by `ERROR: PLAN LOOP BLOCKED`
 *       within 3 attempts instead of looping forever.
 *  3. POSITIVE TEST — 3+ CONSECUTIVE `plan` CALLS WITH REAL CHANGES ARE NOT BLOCKED:
 *     - Calling `plan` 4 consecutive times where each call genuinely modifies `taskState`
 *       (`next_step`, `files`, `open_issue`) MUST succeed every time without `PLAN NO-OP`
 *       or `ERROR: PLAN LOOP BLOCKED`.
 *  4. RESET ON REAL WORK:
 *     - After a `PLAN NO-OP`, executing a real mutating/verification tool (`write`) resets
 *       the no-op counter so a subsequent `plan` call is not falsely blocked.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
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

function findToolResult(msgs, callId) {
  const m = [...msgs].reverse().find(
    (x) => x.role === "tool" && (x.tool_call_id === callId || x.toolCallId === callId),
  );
  return m ? String(m.content || "") : "";
}

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg21b-"));
  setWorkspace(ws);

  try {
    /* ── 1) PLAN NO-OP DETECTION: unchanged -> PLAN NO-OP, changed -> task state updated ── */
    {
      const caseDir = path.join(ws, "case1");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let round = 0;
      const results = {};

      const basePlanArgs = {
        objective: "Build Task API",
        files: "app.py: pending\ntest_app.py: pending",
        next_step: "Write app.py",
        open_issue: "",
      };

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round === 2) results.p1 = findToolResult(msgs, "p1");
          if (round === 3) results.p2 = findToolResult(msgs, "p2");
          if (round === 4) results.p3 = findToolResult(msgs, "p3");

          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "p1", name: "plan", args: { ...basePlanArgs } }],
            };
          }
          if (round === 2) {
            // Identical plan -> zero state change
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "p2", name: "plan", args: { ...basePlanArgs } }],
            };
          }
          if (round === 3) {
            // Genuine change to next_step
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "p3", name: "plan", args: { ...basePlanArgs, next_step: "Write test_app.py" } }],
            };
          }
          return { content: "Done.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Plan Task API");
      assert(
        /task state updated/i.test(results.p1 || "") && !/PLAN NO-OP/i.test(results.p1 || ""),
        `pkg21b [change]: initial plan returns normal 'task state updated' (got ${JSON.stringify((results.p1 || "").slice(0, 140))})`,
      );
      assert(
        /PLAN NO-OP:\s*task state is UNCHANGED/i.test(results.p2 || ""),
        `pkg21b [NO-OP]: identical plan returns 'PLAN NO-OP: task state is UNCHANGED...' (got ${JSON.stringify((results.p2 || "").slice(0, 160))})`,
      );
      assert(
        /task state updated/i.test(results.p3 || "") && !/PLAN NO-OP|PLAN LOOP BLOCKED/i.test(results.p3 || ""),
        `pkg21b [change-after-noop]: genuinely updated plan returns normal 'task state updated' (got ${JSON.stringify((results.p3 || "").slice(0, 140))})`,
      );
    }

    /* ── 2) MANDATORY NEGATIVE TEST: 3 consecutive identical `plan` calls -> 3rd BLOCKED ── */
    {
      const caseDir = path.join(ws, "case2");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let round = 0;
      const results = {};

      const sameArgs = {
        objective: "Build Roles API",
        files: "app.py: pending\ntest_app.py: pending",
        next_step: "Write app.py",
        open_issue: "",
      };

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round === 2) results.c1 = findToolResult(msgs, "c1");
          if (round === 3) results.c2 = findToolResult(msgs, "c2");
          if (round === 4) results.c3 = findToolResult(msgs, "c3");

          if (round <= 3) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `c${round}`, name: "plan", args: { ...sameArgs } }],
            };
          }
          return { content: "Stopping after block.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Plan Roles API");
      assert(
        /task state updated/i.test(results.c1 || "") && !/ERROR:\s*PLAN LOOP BLOCKED/i.test(results.c1 || ""),
        `pkg21b [breaker-1]: 1st plan call succeeds (got ${JSON.stringify((results.c1 || "").slice(0, 120))})`,
      );
      assert(
        /PLAN NO-OP:\s*task state is UNCHANGED/i.test(results.c2 || "") && !/ERROR:\s*PLAN LOOP BLOCKED/i.test(results.c2 || ""),
        `pkg21b [breaker-2]: 2nd identical plan call warns PLAN NO-OP (got ${JSON.stringify((results.c2 || "").slice(0, 140))})`,
      );
      assert(
        /ERROR:\s*PLAN LOOP BLOCKED/i.test(results.c3 || ""),
        `pkg21b [NEGATIVE / breaker-3]: 3rd consecutive identical plan call is HARD-BLOCKED with 'ERROR: PLAN LOOP BLOCKED' (got ${JSON.stringify((results.c3 || "").slice(0, 160))})`,
      );
    }

    /* ── 2b) Downgraded-to-unchanged loop (exact team_tracker_final failure mode) -> blocked within 3 attempts ── */
    {
      const caseDir = path.join(ws, "case2b");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let round = 0;
      const planRes = [];

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round >= 3 && round <= 5) {
            planRes.push(findToolResult(msgs, `loop${round - 2}`));
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "init",
                  name: "plan",
                  args: { objective: "Tracker", files: "a.py: pending\ntest_a.py: pending", next_step: "Write" },
                },
                { id: "w1", name: "write", args: { path: path.join(caseDir, "a.py"), content: "X = 1\n" } },
                { id: "w2", name: "write", args: { path: path.join(caseDir, "test_a.py"), content: "from a import X\ndef test_x(): assert X == 1\n" } },
              ],
            };
          }
          if (round >= 2 && round <= 4) {
            // Model repeatedly sends `: done` on unverified files -> downgraded back to `created` (unchanged!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: `loop${round - 1}`,
                  name: "plan",
                  args: {
                    objective: "Tracker",
                    files: "a.py: done\ntest_a.py: done",
                    next_step: "Task complete 22 out of 22 tests pass",
                    open_issue: "",
                  },
                },
              ],
            };
          }
          return { content: "Done.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build Tracker and run pytest");
      assert(
        planRes.some((r) => /ERROR:\s*PLAN LOOP BLOCKED/i.test(r)),
        `pkg21b [NEGATIVE / downgrade-loop]: repeated downgraded-to-unchanged plan hits 'ERROR: PLAN LOOP BLOCKED' within 3 attempts (results=${JSON.stringify(planRes.map((r) => r.slice(0, 120)))})`,
      );
    }

    /* ── 3) POSITIVE TEST: 3+ consecutive `plan` calls WITH real changes are NEVER blocked ── */
    {
      const caseDir = path.join(ws, "case3");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let round = 0;
      const results = [];

      const evolvingPlans = [
        { objective: "Build App", files: "a.py: pending", next_step: "Create a.py", open_issue: "" },
        { objective: "Build App", files: "a.py: pending\nb.py: pending", next_step: "Create a.py and b.py", open_issue: "" },
        { objective: "Build App", files: "a.py: pending\nb.py: pending\ntest_a.py: pending", next_step: "Add unit tests", open_issue: "" },
        { objective: "Build App", files: "a.py: pending\nb.py: pending\ntest_a.py: pending", next_step: "Run pytest", open_issue: "Need DB config" },
      ];

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round >= 2 && round <= 5) {
            results.push(findToolResult(msgs, `ep${round - 1}`));
          }
          if (round <= evolvingPlans.length) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `ep${round}`, name: "plan", args: evolvingPlans[round - 1] }],
            };
          }
          return { content: "Plan finalized.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Design App architecture plan");
      const allSucceeded =
        results.length === 4 &&
        results.every((r) => /task state updated/i.test(r) && !/PLAN NO-OP|PLAN LOOP BLOCKED/i.test(r));
      assert(
        allSucceeded,
        `pkg21b [POSITIVE]: 4 consecutive plan calls with genuine changes are NEVER blocked (results=${JSON.stringify(results.map((r) => r.slice(0, 90)))})`,
      );
    }

    /* ── 4) REGRESSION / RESET: real write resets no-op streak ── */
    {
      const caseDir = path.join(ws, "case4");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let round = 0;
      let afterWriteRes = "";

      const planArgs = {
        objective: "Build Case4",
        files: "a.py: pending",
        next_step: "Create a.py",
        open_issue: "",
      };

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round === 5) afterWriteRes = findToolResult(msgs, "p3");
          if (round === 1) {
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "p1", name: "plan", args: planArgs }] };
          }
          if (round === 2) {
            // 1st no-op
            return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "p2", name: "plan", args: planArgs }] };
          }
          if (round === 3) {
            // Real work resets no-op streak!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w1", name: "write", args: { path: path.join(caseDir, "a.py"), content: "A = 1\n" } }],
            };
          }
          if (round === 4) {
            // Another plan call after real work -> should NOT be blocked as loop!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "p3", name: "plan", args: { ...planArgs, next_step: "Run verification" } }],
            };
          }
          return { content: "Done.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Create a.py");
      assert(
        /task state updated/i.test(afterWriteRes) && !/PLAN LOOP BLOCKED/i.test(afterWriteRes),
        `pkg21b [reset]: real write resets plan no-op streak so subsequent plan succeeds (got ${JSON.stringify(afterWriteRes.slice(0, 120))})`,
      );
    }
  } finally {
    setWorkspace(prev);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nPackage 21 Phase B: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
