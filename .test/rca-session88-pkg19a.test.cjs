/* Package 19 Phase A (TDD RED -> GREEN):
 * Deep RCA polish for Reviewer Round 7/8 latency spike (FleetPulse v5 live run:
 * rounds 1..6 took 5-11s each, round 8/8 took 1.9s with thinking suppressed at
 * remaining===1, while round 7/8 spiked to 148.9s because thinking was still
 * enabled at remaining===2).
 *
 * Tests:
 *  1. MANDATORY POSITIVE (FleetPulse v5 8-round scenario):
 *     Suppressing thinking for `remaining >= 1 && remaining <= 2` arms suppression
 *     before BOTH Round 7/8 (`remaining === 2`) and Round 8/8 (`remaining === 1`),
 *     preventing the 148.9s Round-7 stall and delivering explicit PASS in < 30s.
 *  2. NEGATIVE / BOUNDARY:
 *     Early inspection rounds (`remaining > 2`, i.e. rounds 1..6 on maxRounds=8)
 *     keep thinking ENABLED (`suppressed === false`) for deep code analysis.
 *  3. REGRESSION (`maxRounds: 1` / pkg6 compatibility):
 *     When `remaining === 0` on a 1-round review, the `remaining <= 2` check does
 *     NOT fire prematurely before `synthAttempt`.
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
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg19a-"));
  fs.writeFileSync(path.join(ws, "jobs.py"), "def ok(): return True\n", "utf8");

  try {
    /* ── 1 & 2) MANDATORY POSITIVE + BOUNDARY: 8-round Reviewer suppresses on Round 7 & 8 (<30s), keeps thinking on Rounds 1..6 ── */
    {
      const t0 = Date.now();
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review jobs.py",
        cwd: ws,
        changedFiles: ["jobs.py"],
        maxRounds: 8,
      });

      let callNum = 0;
      let pendingSuppressed = false;
      const suppressedByRound = {};
      rev.provider = {
        suppressThinkingForNextRequest() {
          pendingSuppressed = true;
        },
        chatTools: async () => {
          callNum++;
          const suppressed = pendingSuppressed;
          pendingSuppressed = false;
          suppressedByRound[callNum] = suppressed;

          if (callNum <= 6) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `r${callNum}`, name: "read", args: { path: "jobs.py" } }],
            };
          }
          if (callNum === 7) {
            // Round 7/8 (after remaining===2): if thinking wasn't suppressed, simulate length-cut stall
            if (!suppressed) {
              return {
                content: "",
                reasoning: "Simulated 148.9s runaway thinking on round 7/8...",
                finishReason: "length",
                toolCalls: [],
              };
            }
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r7", name: "read", args: { path: "jobs.py", offset: 1, limit: 1 } }],
            };
          }
          // Round 8/8: fast explicit PASS with thinking suppressed
          return {
            content: "PASS: All 16 tests pass and jobs.py verified cleanly.",
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      const res = await rev.run();
      const elapsedMs = Date.now() - t0;

      const earlyRoundsEnabled = [1, 2, 3, 4, 5, 6].every((r) => suppressedByRound[r] === false);
      assert(
        earlyRoundsEnabled,
        `boundary: early inspection rounds 1..6 (remaining > 2) keep thinking ENABLED (${JSON.stringify(suppressedByRound)})`,
      );
      assert(
        suppressedByRound[7] === true && suppressedByRound[8] === true && /^PASS\b/i.test(res.summary.trim()) && elapsedMs < 30_000,
        `MANDATORY POSITIVE: remaining <= 2 suppresses thinking on Round 7/8 AND Round 8/8, avoiding 148.9s stall and completing PASS in <30s (r7=${suppressedByRound[7]}, r8=${suppressedByRound[8]}, elapsedMs=${elapsedMs})`,
      );
    }

    /* ── 3) REGRESSION: maxRounds=1 (remaining===0) does NOT double-arm suppression before synthAttempt ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review jobs.py",
        cwd: ws,
        changedFiles: ["jobs.py"],
        maxRounds: 1,
      });
      let suppressedCount = 0;
      let synthCalls = 0;
      rev.provider = {
        suppressThinkingForNextRequest() {
          suppressedCount++;
        },
        chatTools: async (_msgs, tools) => {
          if (tools.length > 0) {
            return { content: "", toolCalls: [{ id: "m1", name: "read", args: { path: "jobs.py" } }] };
          }
          synthCalls++;
          if (synthCalls === 1) return { content: "<tool_call><function=read></function></tool_call>", toolCalls: [] };
          return { content: "PASS: jobs.py verified.", toolCalls: [] };
        },
      };
      const res = await rev.run();
      assert(
        synthCalls === 2 && suppressedCount === 1 && /^PASS\b/i.test(res.summary.trim()),
        `regression (maxRounds=1 / pkg6 compat): remaining===0 does not fire remaining<=2 guard (synthCalls=${synthCalls}, suppressedCount=${suppressedCount})`,
      );
    }
  } finally {
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg19a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
