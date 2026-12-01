/* Package 14 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for Reviewer Subagent budget exhaustion & REVIEW INCOMPLETE
 * (Neural Network Studio session: 20:55:48 -> 21:02:15, leaked narration stub)
 *
 * Tests:
 *  1. allow_full: true auto-injection when Reviewer calls `read` on a >250-line file
 *     without explicit offset/limit (eliminates wasted ast_read refusal rounds).
 *  2. Budget Pacing Warnings injected at round `maxRounds - 2` and `maxRounds - 1`.
 *  3. MANDATORY hasExplicitReviewerVerdict(): rejects narration stubs ("Now let me read
 *     the remaining sections...") as non-verdicts; retries until explicit PASS / ISSUES FOUND.
 *  4. MANDATORY NEGATIVE TEST: Deterministic Mechanical Fallback NEVER claims PASS!
 *     When LLM fails to emit a verdict across all rounds + synthesis, returns honest
 *     REVIEW INCOMPLETE with real mechanical disk facts (present files + line counts,
 *     missing files) — never leaks narration stubs and never triggers Agent onReviewerPass().
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const subMod = require("../dist/agent/subagent.js");
const { createReviewerSubagent } = subMod;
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

const BASE_CFG = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 10,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "sequential" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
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

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg14b-"));
  setWorkspace(ws);

  // Create a real 380-line file (triggers standard read's 250-line ast_read refusal unless allow_full: true)
  const bigLines = [];
  for (let i = 1; i <= 380; i++) {
    bigLines.push(`def fn_${i}(): return ${i}`);
  }
  fs.writeFileSync(path.join(ws, "engine.py"), bigLines.join("\n") + "\n", "utf8");

  try {
    /* ── 1) allow_full: true auto-injection on Reviewer read of large file (>250 lines) ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review engine.py",
        cwd: ws,
        changedFiles: ["engine.py"],
        maxRounds: 4,
      });
      let round = 0;
      let readToolOut = "";
      rev.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r1", name: "read", args: { path: "engine.py" } }],
            };
          }
          const toolMsg = msgs.find((m) => m.role === "tool" && m.tool_call_id === "r1");
          readToolOut = String(toolMsg?.content ?? "");
          return { content: "PASS: engine.py reviewed cleanly.", finishReason: "stop", toolCalls: [] };
        },
      };

      const res = await rev.run();
      assert(
        !readToolOut.includes("REFUSED:") && readToolOut.includes("def fn_1()"),
        `pkg14b allow_full: Reviewer read of 380-line engine.py succeeds without ast_read refusal (out=${readToolOut.slice(0, 120)})`,
      );
      assert(
        res.summary.includes("PASS"),
        `pkg14b allow_full: Reviewer reaches PASS cleanly in 2 rounds (rounds=${res.rounds})`,
      );
    }

    /* ── 2) Pacing Warnings injected at round maxRounds - 2 and maxRounds - 1 ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review engine.py",
        cwd: ws,
        changedFiles: ["engine.py"],
        maxRounds: 5,
      });
      let round = 0;
      let sawWarningAtMinus2 = false;
      let sawWarningAtMinus1 = false;

      rev.provider = {
        chatTools: async (msgs) => {
          round++;
          const lastToolOrUser = [...msgs].reverse().find((m) => m.role === "tool" || m.role === "user");
          const txt = String(lastToolOrUser?.content ?? "");
          // Round 4 sees the output of round 3 (maxRounds - 2 = 3, 2 rounds left)
          if (round === 4 && /BUDGET|2\s+(?:tool\s+)?rounds?\s+left/i.test(txt)) {
            sawWarningAtMinus2 = true;
          }
          // Round 5 sees the output of round 4 (maxRounds - 1 = 4, 1 round left / final round)
          if (round === 5 && /FINAL\s+TOOL\s+ROUND|1\s+(?:tool\s+)?round\s+left/i.test(txt)) {
            sawWarningAtMinus1 = true;
          }
          if (round <= 4) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `c${round}`, name: "read", args: { path: "engine.py", offset: 1, limit: 10 } }],
            };
          }
          return { content: "PASS: inspected and verified.", finishReason: "stop", toolCalls: [] };
        },
      };

      await rev.run();
      assert(
        sawWarningAtMinus2 === true,
        "pkg14b pacing: Reviewer receives budget warning after round maxRounds - 2 (2 rounds left)",
      );
      assert(
        sawWarningAtMinus1 === true,
        "pkg14b pacing: Reviewer receives final-round warning after round maxRounds - 1 (1 round left)",
      );
    }

    /* ── 3) MANDATORY: hasExplicitReviewerVerdict rejects narration stubs and forces real verdict ── */
    {
      const hasFn = typeof subMod.hasExplicitReviewerVerdict === "function";
      assert(hasFn, "subagent.ts exports hasExplicitReviewerVerdict()");
      if (hasFn) {
        assert(
          subMod.hasExplicitReviewerVerdict("Now let me read the remaining sections and run diagnostics/tests:") === false,
          "hasExplicitReviewerVerdict rejects narration stub without PASS/ISSUES FOUND",
        );
        assert(
          subMod.hasExplicitReviewerVerdict("PASS: all 29 tests verified cleanly.") === true &&
            subMod.hasExplicitReviewerVerdict("ISSUES FOUND: engine.py:361 KeyError") === true,
          "hasExplicitReviewerVerdict accepts explicit PASS and ISSUES FOUND",
        );
      } else {
        assert(false, "hasExplicitReviewerVerdict rejects narration stub (missing)");
        assert(false, "hasExplicitReviewerVerdict accepts PASS / ISSUES FOUND (missing)");
      }

      // Live Reviewer loop: narration stub with 0 tool calls MUST be retried for explicit verdict
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review engine.py",
        cwd: ws,
        changedFiles: ["engine.py"],
        maxRounds: 4,
      });
      let round = 0;
      let suppressed = false;
      rev.provider = {
        suppressThinkingForNextRequest() {
          suppressed = true;
        },
        chatTools: async () => {
          round++;
          if (round === 1) {
            // Exact narration stub without PASS or ISSUES FOUND!
            return {
              content: "Now let me read the remaining sections and run diagnostics/tests:",
              finishReason: "stop",
              toolCalls: [],
            };
          }
          return { content: "PASS: engine.py verified with zero issues.", finishReason: "stop", toolCalls: [] };
        },
      };

      const res = await rev.run();
      assert(
        round === 2 && suppressed && res.summary.includes("PASS:"),
        `pkg14b verdict guard: narration stub is rejected and retried until explicit PASS/ISSUES FOUND (rounds=${round}, suppressed=${suppressed}, summary=${res.summary.slice(0, 90)})`,
      );
    }

    /* ── 4) MANDATORY NEGATIVE TEST: Deterministic Mechanical Fallback NEVER claims PASS ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review engine.py and missing_file.py",
        cwd: ws,
        changedFiles: ["engine.py", "missing_file.py"],
        maxRounds: 2,
      });
      let calls = 0;
      rev.provider = {
        suppressThinkingForNextRequest() {},
        chatTools: async (_msgs, tools) => {
          calls++;
          if (tools && tools.length > 0) {
            return {
              content: "Now let me read the remaining sections and run diagnostics/tests:",
              finishReason: "tool_calls",
              toolCalls: [{ id: `t${calls}`, name: "read", args: { path: "engine.py", offset: 1, limit: 5 } }],
            };
          }
          // Synthesis fails to emit PASS or ISSUES FOUND (returns narration stub)
          return {
            content: "Now let me read the remaining sections and run diagnostics/tests:",
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      const res = await rev.run();
      // Strip explicit negative phrases like "do NOT treat as PASS" / "no LLM PASS" / "PASS/ISSUES" before checking for false PASS
      const cleaned = res.summary
        .replace(/no\s+LLM\s+PASS/gi, "")
        .replace(/do\s+NOT\s+(?:treat|claim)\s+(?:as\s+)?(?:LLM\s+)?PASS/gi, "")
        .replace(/PASS\s*\/\s*ISSUES(?:\s+FOUND)?/gi, "");
      assert(
        /REVIEW\s+INCOMPLETE/i.test(res.summary) && !/\bPASS\b/.test(cleaned),
        `MANDATORY NEGATIVE: Mechanical Fallback returns REVIEW INCOMPLETE and NEVER claims PASS (summary=${res.summary.slice(0, 180)})`,
      );
      assert(
        !res.summary.includes("Now let me read the remaining sections"),
        `MANDATORY NEGATIVE: narration stub is NEVER leaked as review summary (summary=${res.summary.slice(0, 140)})`,
      );
      assert(
        /mechanical\s+fallback/i.test(res.summary) &&
          res.summary.includes("engine.py") &&
          /380\s*lines/i.test(res.summary) &&
          /missing_file\.py.*missing/i.test(res.summary),
        `MANDATORY NEGATIVE: Mechanical Fallback includes real disk facts (engine.py 380 lines + missing_file.py missing) (summary=${res.summary.slice(0, 220)})`,
      );

      // Verify Agent.ts keeps Fail-Closed handling on the mechanical fallback (NEVER treats as PASS!)
      const ui = mkUi();
      const agent = new Agent({ ...BASE_CFG }, ui);
      agent.spawnReviewer = async () => res;
      let aRound = 0;
      agent.provider = {
        chatTools: async () => {
          aRound++;
          if (aRound === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "rv1", name: "review", args: { focus: "check all files" } }],
            };
          }
          return { content: "Acknowledged incomplete review.", finishReason: "stop", toolCalls: [] };
        },
      };
      await agent.run("Run review on engine.py");
      assert(
        ui.warns.some((w) => w.includes("REVIEW INCOMPLETE — not treated as PASS")),
        `MANDATORY NEGATIVE: Agent treats mechanical fallback as REVIEW INCOMPLETE — never PASS (warns=${JSON.stringify(ui.warns)})`,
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

  console.log(`\nrca-session88-pkg14b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
