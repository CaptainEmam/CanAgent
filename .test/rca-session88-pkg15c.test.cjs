/* Package 15 Phase C (TDD RED -> GREEN):
 * Deep RCA fix for Main Loop Budget Pacing (inventory_pulse live run hit
 * max-iterations (96) right after All planned files verified while running
 * extra optional browser clicks, cutting off before final summary & Reviewer!)
 *
 * Tests:
 *  1. MANDATORY CONDITION 2 (One-Shot Pacing):
 *     - Does NOT fire when remaining > 6.
 *     - Fires ONCE when remaining === 6 with exact message:
 *       "[BUDGET WARNING: 6 tool iterations remaining — wrap up remaining checks, run review if needed, and deliver your final summary.]"
 *     - Does NOT repeat on remaining = 5, 4, 3, 2, 1 (total count strictly === 1).
 *  2. Integration test:
 *     - When the model receives the budget warning at remaining === 6, it stops
 *       extra interactive checks and wraps up cleanly with turnOutcome === "completed"
 *       (never crashing into max-iterations).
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

const EXPECTED_WARNING =
  "[BUDGET WARNING: 6 tool iterations remaining — wrap up remaining checks, run review if needed, and deliver your final summary.]";

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 12,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", browser: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg15c-"));
  setWorkspace(ws);
  fs.writeFileSync(path.join(ws, "app.py"), "x = 1\n", "utf8");

  try {
    /* ── 1) MANDATORY CONDITION 2: Fires ONCE at remaining === 6, never >6, never repeats 5..1 ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 12 }, ui);
      // Stub a benign observation tool so redundancy/read-spiral guards never interfere
      agent.tools.set("browser_snapshot", {
        spec: { name: "browser_snapshot", description: "snap", parameters: {} },
        run: async () => ({ output: "page: App — http://127.0.0.1:8002/\n\n[DOM HEALTH] OK" }),
      });

      let round = 0;
      let firedBeforeRemaining6 = false;
      let sawExactTextAtRemaining6 = false;
      let finalMsgWarningCount = 0;

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          const warnMsgs = msgs.filter(
            (m) => typeof m.content === "string" && m.content.includes("[BUDGET WARNING:"),
          );
          // Rounds 1..6 occur while remaining after previous step was > 6 (12, 11, 10, 9, 8, 7)
          if (round <= 6 && warnMsgs.length > 0) {
            firedBeforeRemaining6 = true;
          }
          // Round 7 is the first round after step=5 (6th round) finished -> remaining === 6!
          if (round === 7 && warnMsgs.some((m) => m.content.includes(EXPECTED_WARNING))) {
            sawExactTextAtRemaining6 = true;
          }
          finalMsgWarningCount = warnMsgs.length;
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `s${round}`, name: "browser_snapshot", args: {} }],
          };
        },
      };

      await agent.run("Inspect app");
      const warnUiCount = ui.warns.filter((w) => /6 tool iterations remaining/i.test(w)).length;

      assert(
        firedBeforeRemaining6 === false,
        "MANDATORY: budget warning NEVER fires while remaining > 6",
      );
      assert(
        sawExactTextAtRemaining6 === true,
        "MANDATORY: exact [BUDGET WARNING: 6 tool iterations remaining ...] injected right at remaining === 6",
      );
      assert(
        finalMsgWarningCount === 1 && warnUiCount === 1,
        `MANDATORY: budget warning fires strictly ONCE and does NOT repeat for remaining 5..1 (msgCount=${finalMsgWarningCount}, warnCount=${warnUiCount})`,
      );
    }

    /* ── 2) Integration test: model receives warning at remaining === 6 and wraps up as completed ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 12 }, ui);
      agent.tools.set("browser_snapshot", {
        spec: { name: "browser_snapshot", description: "snap", parameters: {} },
        run: async () => ({ output: "page: App — http://127.0.0.1:8002/\n\n[DOM HEALTH] OK" }),
      });

      let round = 0;
      let wrappedUpRound = -1;
      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          const sawBudgetWarn = msgs.some(
            (m) => typeof m.content === "string" && m.content.includes("[BUDGET WARNING: 6 tool iterations remaining"),
          );
          if (sawBudgetWarn) {
            wrappedUpRound = round;
            return {
              content: "All checks verified cleanly. Wrapping up before budget limit.",
              finishReason: "stop",
              toolCalls: [],
            };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `s${round}`, name: "browser_snapshot", args: {} }],
          };
        },
      };

      await agent.run("Inspect app interactively");
      assert(
        wrappedUpRound === 7 && agent.turnOutcome === "completed",
        `integration: model sees pacing warning on round 7 and finishes cleanly as completed (wrappedUpRound=${wrappedUpRound}, outcome=${agent.turnOutcome})`,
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

  console.log(`\nrca-session88-pkg15c.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
