/* Package 17 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for Reviewer premature `ISSUES FOUND:` / thinking-out-loud
 * verdict leaks (StagePass v3 live run 1919s->2161s: Reviewer started writing
 * `ISSUES FOUND:` while still thinking out loud — "Let me re-check... Actually..."
 * — and debunked its own findings mid-response, falsely arming `[Reviewer] Issues found`).
 *
 * Tests:
 *  1. MANDATORY NEGATIVE #1: `hasExplicitReviewerVerdict()` rejects thinking-out-loud
 *     drafts containing "Let me re-check..." / "Actually..." hedging.
 *  2. MANDATORY NEGATIVE #2: `createReviewerSubagent()` rejects a thinking-out-loud
 *     draft on round 1, retries for a finalized verdict, and its system prompt
 *     explicitly requires deciding the verdict BEFORE writing PASS:/ISSUES FOUND:.
 *  3. SELF-RETRACTION -> PASS: When a review output starts with `ISSUES FOUND:`
 *     but retracts/negates its findings in the same response ("no actual bugs" /
 *     "actually ... fine" / "Final verdict: PASS"), Agent classifies final verdict
 *     as PASS (NOT `[Reviewer] Issues found`).
 *  4. REGRESSION: Genuine explicit `ISSUES FOUND:` still flags `[Reviewer] Issues found`.
 *  5. REGRESSION: Genuine explicit `PASS:` still passes cleanly.
 *  6. REGRESSION: `REVIEW INCOMPLETE` still fails closed (`turnOutcome === "unverified"`).
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createReviewerSubagent, hasExplicitReviewerVerdict } = require("../dist/agent/subagent.js");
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
  maxIterations: 8,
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
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg17b-"));
  setWorkspace(ws);
  fs.writeFileSync(path.join(ws, "events.py"), "def stats(): return {'total': 0}\n", "utf8");

  try {
    /* ── 1) MANDATORY NEGATIVE #1: thinking-out-loud drafts are NOT valid verdicts ── */
    {
      const thinkingDraft1 =
        "ISSUES FOUND:\n\n1. Missing /api/events/stats route... Let me re-check app/routes/events.py... Actually, let me verify whether coalesce handles None.";
      const thinkingDraft2 =
        "Let me re-check whether this is PASS or ISSUES FOUND — actually I need to verify database.py first.";

      assert(
        hasExplicitReviewerVerdict(thinkingDraft1) === false,
        "MANDATORY NEGATIVE: hasExplicitReviewerVerdict rejects premature ISSUES FOUND with 'Let me re-check... Actually...'",
      );
      assert(
        hasExplicitReviewerVerdict(thinkingDraft2) === false,
        "MANDATORY NEGATIVE: hasExplicitReviewerVerdict rejects thinking-out-loud prose mentioning PASS/ISSUES FOUND",
      );
    }

    /* ── 2) MANDATORY NEGATIVE #2: Reviewer subagent rejects thinking-out-loud draft & retries + strict prompt ── */
    {
      const rev = createReviewerSubagent({
        cfg: BASE_CFG,
        focus: "Review events.py",
        cwd: ws,
        changedFiles: ["events.py"],
        maxRounds: 4,
      });

      let round = 0;
      let sysPrompt = "";
      rev.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round === 1) {
            sysPrompt = String(msgs[0]?.content ?? "");
            // Model emits premature ISSUES FOUND while thinking out loud!
            return {
              content:
                "ISSUES FOUND:\n1. Possible empty sum bug in events.py... Let me re-check... Actually coalesce handles it.",
              finishReason: "stop",
              toolCalls: [],
            };
          }
          return {
            content: "PASS: Verified events.py cleanly — no issues found.",
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      const res = await rev.run();
      assert(
        round === 2 && /^PASS\b/i.test(res.summary.trim()),
        `MANDATORY NEGATIVE: createReviewerSubagent rejects thinking-out-loud draft on round 1 and retries for finalized verdict (rounds=${round}, summary=${res.summary.slice(0, 90)})`,
      );
      assert(
        /before writing|finalize|do not think out loud|never.*re-check/i.test(sysPrompt),
        `Reviewer systemPrompt enforces deciding verdict before emitting PASS:/ISSUES FOUND: (tail=${sysPrompt.slice(-180)})`,
      );
    }

    /* ── 3) SELF-RETRACTED ISSUES FOUND -> Agent resolves final verdict as PASS (not Issues Found) ── */
    {
      const selfRetractedCases = [
        "ISSUES FOUND:\n\n1. Missing /api/events/stats route — however the router is mounted at /api/events which is fine. Actually, coalesce handles empty tables properly and there are no actual bugs found.\n\nFinal verdict: PASS.",
        "ISSUES FOUND:\n1. Potential None return on empty stats — actually func.coalesce(func.sum(...), 0) already handles empty rows, so all implementations are correct and no real issues exist.",
      ];

      for (let idx = 0; idx < selfRetractedCases.length; idx++) {
        const ui = mkUi();
        const agent = new Agent({ ...BASE_CFG, maxIterations: 6 }, ui);
        agent.setTaskState({
          objective: "Verify StagePass",
          nextStep: "Run final review",
          openIssue: "",
          files: "events.py: done",
        });
        agent.tools.set("review", {
          spec: { name: "review", description: "review", parameters: {} },
          run: async () => ({ output: selfRetractedCases[idx] }),
        });

        let round = 0;
        agent.provider = {
          chatTools: async () => {
            round++;
            if (round === 1) {
              return {
                content: "",
                finishReason: "tool_calls",
                toolCalls: [{ id: `sr${idx}`, name: "review", args: {} }],
              };
            }
            return { content: "All verified and ready.", finishReason: "stop", toolCalls: [] };
          },
        };

        await agent.run("Run final review on StagePass");
        const openIssue = agent.getTaskState()?.openIssue ?? "";
        assert(
          !openIssue.startsWith("[Reviewer]") && agent.turnOutcome === "completed",
          `self-retracted ISSUES FOUND case #${idx + 1} resolves as PASS, not [Reviewer] Issues found (openIssue=${JSON.stringify(openIssue)}, outcome=${agent.turnOutcome})`,
        );
      }
    }

    /* ── 4) REGRESSION: Genuine explicit ISSUES FOUND still flags [Reviewer] Issues found ── */
    {
      const realIssues =
        "ISSUES FOUND:\n1. app/routes/events.py:63 — db.flush() runs before setting event.status = 'sold_out', causing stale status after refresh.";
      assert(
        hasExplicitReviewerVerdict(realIssues) === true,
        "regression: hasExplicitReviewerVerdict accepts genuine explicit ISSUES FOUND",
      );

      const ui = mkUi();
      const agent = new Agent({ ...BASE_CFG, maxIterations: 6 }, ui);
      agent.setTaskState({
        objective: "Verify StagePass",
        nextStep: "All planned files verified",
        openIssue: "",
        files: "events.py: done",
      });
      agent.tools.set("review", {
        spec: { name: "review", description: "review", parameters: {} },
        run: async () => ({ output: realIssues }),
      });
      let round = 0;
      let sawFlaggedOpenIssue = false;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "ri1", name: "review", args: {} }],
            };
          }
          sawFlaggedOpenIssue = (agent.getTaskState()?.openIssue ?? "").startsWith("[Reviewer]");
          return { content: "Acknowledged reviewer findings.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Review code");
      assert(
        sawFlaggedOpenIssue === true,
        `regression: genuine explicit ISSUES FOUND still sets [Reviewer] openIssue (saw=${sawFlaggedOpenIssue})`,
      );
    }

    /* ── 5) REGRESSION: Genuine explicit PASS still accepted cleanly ── */
    {
      const cleanPass = "PASS: All 12 files verified and async pytest passes cleanly.";
      assert(
        hasExplicitReviewerVerdict(cleanPass) === true,
        "regression: hasExplicitReviewerVerdict accepts genuine explicit PASS",
      );
    }

    /* ── 6) REGRESSION: REVIEW INCOMPLETE still fails closed (unverified) ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...BASE_CFG, maxIterations: 6 }, ui);
      agent.tools.set("review", {
        spec: { name: "review", description: "review", parameters: {} },
        run: async () => ({
          output:
            "REVIEW INCOMPLETE (mechanical fallback — no LLM verdict produced; do NOT treat as PASS): events.py (present, 1 lines).",
        }),
      });
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "inc1", name: "review", args: {} }],
            };
          }
          return { content: "Done.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Review code");
      const sawWarn = ui.warns.some((w) => /REVIEW INCOMPLETE/i.test(w));
      assert(
        sawWarn && agent.turnOutcome === "unverified",
        `regression: REVIEW INCOMPLETE still fails closed as unverified (sawWarn=${sawWarn}, outcome=${agent.turnOutcome})`,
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

  console.log(`\nrca-session88-pkg17b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
