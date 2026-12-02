/* Package 18 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for Reviewer subagent burning 355s inside `<think>` on late
 * rounds (7/8, 8/8, synthAttempt=0) and collapsing to `REVIEW INCOMPLETE`
 * (BookVault v4 live run 1369.5s -> 1725.1s).
 *
 * Tests:
 *  1. MANDATORY POSITIVE (finishReason === "length" recovery):
 *     Even when Reviewer hits `finishReason: "length"` inside `<think>` (including
 *     on a late/final round), it handles length-cut cleanly, retries with thinking
 *     suppressed (`suppressThinkingForNextRequest`), and produces an explicit
 *     PASS / ISSUES FOUND verdict in < 30s (never collapsing to REVIEW INCOMPLETE).
 *  2. POSITIVE (Final-round thinking suppression):
 *     When `remaining === 1` (entering final loop round `maxRounds`), Reviewer
 *     automatically calls `suppressThinkingForNextRequest()` so the final round
 *     does not burn 140s inside `<think>`.
 *  3. POSITIVE (Synthesis attempt 0 thinking suppression):
 *     When tool budget is exhausted and Reviewer enters `synthAttempt === 0`,
 *     it calls `suppressThinkingForNextRequest()` immediately on attempt 0
 *     (not waiting for attempt 1) and delivers explicit verdict in 1 call.
 *  4. REGRESSION (Fail-Closed REVIEW INCOMPLETE preserved):
 *     When LLM genuinely emits empty/non-verdict responses even with thinking
 *     suppressed, Reviewer still returns honest `REVIEW INCOMPLETE` (never PASS).
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createReviewerSubagent } = require("../dist/agent/subagent.js");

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

(async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg18a-"));
  fs.writeFileSync(path.join(ws, "book.py"), "class Book:\n    pass\n", "utf8");

  try {
    /* ── 1) MANDATORY POSITIVE: finishReason === "length" inside <think> recovers without thinking (< 30s) ── */
    {
      const t0 = Date.now();
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review book.py",
        cwd: ws,
        changedFiles: ["book.py"],
        maxRounds: 4,
      });

      let callNum = 0;
      let pendingSuppressed = false;
      const callLog = [];
      rev.provider = {
        suppressThinkingForNextRequest() {
          pendingSuppressed = true;
        },
        chatTools: async () => {
          callNum++;
          const suppressed = pendingSuppressed;
          pendingSuppressed = false;
          callLog.push({ callNum, suppressed });

          if (callNum === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r1", name: "read", args: { path: "book.py" } }],
            };
          }
          if (callNum === 2) {
            // 1st generation-cap cut inside <think>
            return {
              content: "",
              reasoning: "Let me carefully analyze every single line of book.py...",
              finishReason: "length",
              toolCalls: [],
            };
          }
          if (callNum === 3) {
            // Model does one more read after 1st recovery
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r3", name: "read", args: { path: "book.py", offset: 1, limit: 2 } }],
            };
          }
          if (callNum === 4) {
            // 2nd generation-cap cut on the final round (exact BookVault v4 crash!)
            return {
              content: "",
              reasoning: "Now synthesizing all findings in detail...",
              finishReason: "length",
              toolCalls: [],
            };
          }
          // Recovery call (must have thinking suppressed!)
          if (suppressed) {
            return {
              content: "PASS: book.py inspected and verified cleanly.",
              finishReason: "stop",
              toolCalls: [],
            };
          }
          return {
            content: "",
            reasoning: "Still stuck thinking because suppression was not armed!",
            finishReason: "length",
            toolCalls: [],
          };
        },
      };

      const res = await rev.run();
      const elapsedMs = Date.now() - t0;
      const recoveryCall = callLog.find((c) => c.callNum === 5);

      assert(
        /^PASS\b/i.test(res.summary.trim()) &&
          !res.summary.includes("REVIEW INCOMPLETE") &&
          recoveryCall?.suppressed === true &&
          elapsedMs < 30_000,
        `MANDATORY POSITIVE: Reviewer recovers from finishReason="length" inside <think> with thinking suppressed and emits PASS in <30s (elapsedMs=${elapsedMs}, calls=${JSON.stringify(callLog)}, summary=${res.summary.slice(0, 90)})`,
      );
    }

    /* ── 2) POSITIVE: entering final loop round (remaining === 1) auto-suppresses thinking ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review book.py",
        cwd: ws,
        changedFiles: ["book.py"],
        maxRounds: 4,
      });

      let callNum = 0;
      let pendingSuppressed = false;
      let round4Suppressed = false;
      rev.provider = {
        suppressThinkingForNextRequest() {
          pendingSuppressed = true;
        },
        chatTools: async () => {
          callNum++;
          const suppressed = pendingSuppressed;
          pendingSuppressed = false;
          if (callNum === 4) {
            round4Suppressed = suppressed;
            return { content: "PASS: verified cleanly on final round.", finishReason: "stop", toolCalls: [] };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `f${callNum}`, name: "read", args: { path: "book.py" } }],
          };
        },
      };

      const res = await rev.run();
      assert(
        round4Suppressed === true && /^PASS\b/i.test(res.summary.trim()),
        `positive: remaining === 1 auto-arms suppressThinkingForNextRequest before final round 4/4 (round4Suppressed=${round4Suppressed})`,
      );
    }

    /* ── 3) POSITIVE: synthesis attempt 0 immediately suppresses thinking (no wasted 35s thinking synth) ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review book.py",
        cwd: ws,
        changedFiles: ["book.py"],
        maxRounds: 2,
      });

      let callNum = 0;
      let pendingSuppressed = false;
      let synth0Suppressed = false;
      let synthCalls = 0;
      rev.provider = {
        suppressThinkingForNextRequest() {
          pendingSuppressed = true;
        },
        chatTools: async (_msgs, schemas) => {
          callNum++;
          const suppressed = pendingSuppressed;
          pendingSuppressed = false;
          if (Array.isArray(schemas) && schemas.length === 0) {
            synthCalls++;
            if (synthCalls === 1) synth0Suppressed = suppressed;
            return {
              content: "ISSUES FOUND:\n1. book.py:1 — Book class is an empty stub.",
              finishReason: "stop",
              toolCalls: [],
            };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `s${callNum}`, name: "read", args: { path: "book.py" } }],
          };
        },
      };

      const res = await rev.run();
      assert(
        synth0Suppressed === true && synthCalls === 1 && /^ISSUES FOUND\b/i.test(res.summary.trim()),
        `positive: synthAttempt === 0 suppresses thinking immediately and emits verdict on first synth call (synth0Suppressed=${synth0Suppressed}, synthCalls=${synthCalls})`,
      );
    }

    /* ── 4) REGRESSION: genuine empty responses still fail closed with REVIEW INCOMPLETE ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review book.py",
        cwd: ws,
        changedFiles: ["book.py"],
        maxRounds: 2,
      });
      rev.provider = {
        suppressThinkingForNextRequest() {},
        chatTools: async () => ({ content: "", finishReason: "stop", toolCalls: [] }),
      };

      const res = await rev.run();
      assert(
        res.summary.includes("REVIEW INCOMPLETE") && !/^PASS\b/i.test(res.summary.trim()),
        `regression: genuine empty non-verdict responses still fail closed as REVIEW INCOMPLETE (summary=${res.summary.slice(0, 90)})`,
      );
    }
  } finally {
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg18a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
