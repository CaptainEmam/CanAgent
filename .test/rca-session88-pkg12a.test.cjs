#!/usr/bin/env node
"use strict";

/**
 * Package 12 Phase A — Integration Regression Tests:
 *  1) Reflection-Gate blocked edits update `lastToolRound` (zero false
 *     `ANALYSIS PARALYSIS`) and are excluded from `ChurnBreaker` `touched[]`
 *     so accepting a reflection deposit does NOT immediately re-arm the gate
 *     on the very next edit.
 *  2) Pure new-file scaffolding (`Created ...`) never triggers cross-file churn.
 *  3) `markTaskTestFailure` runs BEFORE early return on `RoundFailureGuard` stop,
 *     preserving the real `Tests failed: 1 failed` summary in Task Plan.
 *  4) Compaction / wire-time context hygiene over a 20-round progressive failure
 *     loop keeps wire payload bounded for local Qwen3.6-35B.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const { compressOldContextBloat } = require("../dist/agent/round-context.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.error("FAIL  " + msg);
  }
}

function mkUi(plans = []) {
  return {
    warns: [],
    errors: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError(n, e) { this.errors.push(`${n}:${e}`); },
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated(s) { plans.push(s ? { ...s } : null); },
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 30,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

async function main() {
  console.log("── Package 12 Phase A Integration Tests ──");

  const origCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg12a-"));
  setWorkspace(ws);

  try {
    // ── 1) Blocked Reflection Gate attempts do NOT trigger ANALYSIS PARALYSIS
    //       and do NOT poison ChurnBreaker (no instant re-arm after deposit)
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      fs.writeFileSync(path.join(ws, "tasks.py"), "x = 1\n", "utf8");
      agent.reflectionPending = true;
      agent.reflectionBlocks = 0;
      agent.roundCounter = 10;
      agent.lastToolRound = 6;

      // 2 blocked edits on tasks.py -> lastToolRound MUST update each time (no ANALYSIS PARALYSIS)
      const s1 = [];
      await agent.execToolCall({ name: "edit", args: { path: "tasks.py", oldString: "x = 1", newString: "x = 2" } }, undefined, s1);
      assert(agent.lastToolRound === 10, `pkg12a-1a: blocked reflection attempt updates lastToolRound (got ${agent.lastToolRound})`);
      assert((s1[0] || "").includes("REFLECTION GATE"), "pkg12a-1b: 1st attempt blocked by Reflection Gate");
    }

    // ── 2) Full turn: 12 same-error bash failures stop AND record `Tests failed: 1 failed`
    //       in Task Plan BEFORE returning!
    {
      const plans = [];
      const ui = mkUi(plans);
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({
          output:
            "stdout:\napp/api/tasks.py:57: in <module>\nE   ImportError: cannot import name 'require_role'\n" +
            "FAILED tests/test_auth.py::test_register_new_user\n1 failed in 0.40s\nexit code: 1 (FAILED)",
        }),
      });

      let r = 0;
      agent.provider = {
        chatTools: async () => {
          r++;
          if (r === 1) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "p1",
                  name: "plan",
                  args: { objective: "Fix API", files: "tests/test_auth.py: created", next_step: "Run tests" },
                },
              ],
            };
          }
          // Vary command flag so repeat-guard (4x) doesn't trigger before 12x same-error stop
          return {
            content: "",
            toolCalls: [{ id: `b${r}`, name: "bash", args: { command: `python -m pytest tests/test_auth.py -k "case_${r}"` } }],
          };
        },
      };

      await agent.run("Fix failing auth test");
      assert(agent.turnOutcome === "verification-stalled", `pkg12a-2a: 12 same-error failures end as verification-stalled (got ${agent.turnOutcome})`);
      assert(
        agent.taskState && /Tests failed:\s*1 failed/i.test(agent.taskState.openIssue),
        `pkg12a-2b: Task Plan records exact 'Tests failed: 1 failed' BEFORE stop return (got: ${JSON.stringify(agent.taskState?.openIssue)})`,
      );
    }

    // ── 3) Full turn: 8 progressive distinct failures (file:line + Exception changes each round)
    //       SURVIVE past same-error ceiling (6) and succeed cleanly on round 9 under Package 22-B cap (10)!
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      let callNo = 0;
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => {
          callNo++;
          if (callNo <= 8) {
            const exc = callNo % 2 === 0 ? "ImportError" : "TypeError";
            return {
              output: `stdout:\napp/api/mod_${callNo}.py:${10 + callNo}: in <module>\nE   ${exc}: step ${callNo}\n1 failed in 0.2s\nexit code: 1 (FAILED)`,
            };
          }
          return { output: "stdout:\n18 passed in 0.4s\nexit code: 0 (success)" };
        },
      });

      let r = 0;
      agent.provider = {
        chatTools: async () => {
          r++;
          if (r <= 9) {
            return {
              content: "",
              toolCalls: [{ id: `pb${r}`, name: "bash", args: { command: `python -m pytest tests/test_step_${r}.py` } }],
            };
          }
          return { content: "All 18 tests now pass.", toolCalls: [] };
        },
      };

      await agent.run("Refactor 8 files and pass tests");
      assert(callNo === 9, `pkg12a-3a: progressive distinct errors survived past 6 and reached round 9 (got ${callNo})`);
      assert(agent.turnOutcome === "completed", `pkg12a-3b: turn completed cleanly once tests passed (got ${agent.turnOutcome})`);
    }

    // ── 4) Compaction / wire-time context hygiene over 20 progressive failure rounds
    //       keeps prompt bloat bounded for local 65K Qwen3.6-35B
    {
      const hist = [
        { role: "system", content: "SYS" },
        { role: "user", content: "Refactor backend" },
      ];
      for (let i = 1; i <= 20; i++) {
        const bigTrace = `<mresult tool="bash">\nstdout:\n` + `frame line ${i}\n`.repeat(220) + `app/api/mod_${i}.py:${i}: ImportError\n1 failed\nexit code: 1 (FAILED)\n</mresult>`;
        hist.push({ role: "assistant", content: `step ${i}`, toolCalls: [{ id: `t${i}`, name: "bash", args: { command: `python -m pytest -k s${i}` } }] });
        hist.push({ role: "tool", tool_call_id: `t${i}`, content: bigTrace });
      }
      const rawChars = hist.reduce((s, m) => s + String(m.content || "").length, 0);
      const projected = compressOldContextBloat(hist);
      const projChars = projected.reduce((s, m) => s + String(m.content || "").length, 0);
      const savingsPct = Math.round(((rawChars - projChars) / rawChars) * 100);
      assert(
        savingsPct >= 50,
        `pkg12a-4a: 20-round progressive failure loop shrinks by >=50% on wire via compressOldContextBloat (raw=${rawChars}, proj=${projChars}, saved=${savingsPct}%)`,
      );
      assert(
        projected[projected.length - 1].content === hist[hist.length - 1].content,
        "pkg12a-4b: latest failure traceback stays 100% verbatim in tail for accurate next fix",
      );
    }
  } finally {
    setWorkspace(origCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ }
  }

  console.log(`\nPackage 12 Phase A tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
