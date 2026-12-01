/* Package 16 Phase C (TDD RED -> GREEN):
 * Deep RCA fix for Post-Reviewer Wrap-Up Budget Margin (clinic_queue live run:
 * Reviewer emitted explicit PASS with minor unused-import note at remaining === 2;
 * agent ran edit (rem=1) + pytest 18/18 (rem=0) and hit max-iterations right before
 * delivering its final summary).
 *
 * Tests:
 *  1. POSITIVE + FULL INTEGRATION:
 *     Reviewer PASS at remaining === 2 -> edit -> pytest (pass) -> final summary -> completed.
 *     Proves agent receives at least +1 extra round (or +2) beyond maxIterations and
 *     finishes cleanly with turnOutcome === "completed" instead of "max-iterations".
 *  2. NEGATIVE (No Reviewer PASS):
 *     Without Reviewer PASS, strictly NO extra round is granted; loop stops at maxIterations.
 *  3. NEGATIVE (REVIEW INCOMPLETE at remaining === 2):
 *     Non-PASS review verdict ("REVIEW INCOMPLETE") does NOT grant extra wrap-up round.
 *  4. NEGATIVE (Reviewer PASS when remaining > 2):
 *     When Reviewer PASS happens early (remaining === 5 > 2), NO extra round is granted.
 *  5. BOUNDEDNESS / ONE-SHOT REGRESSION:
 *     Even if model keeps calling tools (and calls review PASS again) after getting the
 *     post-review margin, extension is strictly one-shot and bounded (<= maxIterations + 2)
 *     and terminates honestly with turnOutcome === "max-iterations".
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
  maxIterations: 6,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", browser: "allow" },
};

function installStubTools(agent, opts = {}) {
  let snapCount = 0;
  agent.tools.set("browser_snapshot", {
    spec: { name: "browser_snapshot", description: "snap", parameters: {} },
    run: async () => ({
      output: `page: App (#${++snapCount}) — http://127.0.0.1:8003/\n\n[DOM HEALTH] OK`,
      meta: { domHealthOk: true },
    }),
  });
  agent.tools.set("review", {
    spec: { name: "review", description: "review", parameters: {} },
    run: async () => ({
      output: opts.reviewOutput ?? "PASS: all endpoints verified. Minor note: unused import os in app.py.",
    }),
  });
  agent.tools.set("bash", {
    spec: { name: "bash", description: "bash", parameters: {} },
    run: async (args) => {
      if (opts.onBash) opts.onBash(args);
      return { output: "2 passed in 0.12s\n[exit 0]" };
    },
  });
}

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg16c-"));
  setWorkspace(ws);

  try {
    /* ── 1) POSITIVE + FULL INTEGRATION: Reviewer PASS (rem=2) -> edit -> pytest -> final summary -> completed ── */
    {
      const appPath = path.join(ws, "app.py");
      fs.writeFileSync(appPath, "import os\n\ndef add(a, b):\n    return a + b\n", "utf8");
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 6 }, ui);
      let sawPytest = false;
      installStubTools(agent, {
        reviewOutput: "PASS: all checks verified cleanly. Minor optional note: unused import os in app.py.",
        onBash: (args) => {
          if (/pytest/i.test(String(args?.command ?? ""))) sawPytest = true;
        },
      });

      let round = 0;
      let sawEdit = false;
      let deliveredSummary = false;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            // step=0 -> rem=5
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r1", name: "read", args: { path: "app.py" } }],
            };
          }
          if (round === 2 || round === 3) {
            // step=1 (rem=4), step=2 (rem=3)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `r${round}`, name: "browser_snapshot", args: {} }],
            };
          }
          if (round === 4) {
            // step=3 -> remaining === 2! Reviewer returns PASS.
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r4", name: "review", args: {} }],
            };
          }
          if (round === 5) {
            sawEdit = true;
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "r5",
                  name: "edit",
                  args: { path: "app.py", oldString: "import os\n\n", newString: "" },
                },
              ],
            };
          }
          if (round === 6) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "r6", name: "bash", args: { command: "pytest -q" } }],
            };
          }
          // Round 7 (requires >= +1 extra wrap-up round beyond maxIterations=6!)
          deliveredSummary = true;
          return {
            content: "Removed the unused import in app.py and confirmed all 2 pytest tests pass.",
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Clean up app.py after review and verify tests");
      const fileCleaned = !fs.readFileSync(appPath, "utf8").includes("import os");

      assert(
        round === 7 && sawEdit && fileCleaned && sawPytest && deliveredSummary && agent.turnOutcome === "completed",
        `MANDATORY POSITIVE + INTEGRATION: Reviewer PASS at remaining=2 grants wrap-up margin to finish edit + pytest + final summary as completed (round=${round}, edit=${sawEdit}, cleaned=${fileCleaned}, pytest=${sawPytest}, summary=${deliveredSummary}, outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 2) NEGATIVE: No Reviewer PASS -> strictly NO extra round granted ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 6 }, ui);
      installStubTools(agent);
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `n${round}`, name: "browser_snapshot", args: {} }],
          };
        },
      };

      await agent.run("Keep inspecting without review");
      assert(
        round === 6 && agent.turnOutcome === "max-iterations",
        `negative (no Reviewer PASS): strictly no extra round granted, stops at maxIterations=6 (round=${round}, outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 3) NEGATIVE: REVIEW INCOMPLETE at remaining === 2 -> NOT a PASS, NO extra round ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 6 }, ui);
      installStubTools(agent, {
        reviewOutput: "REVIEW INCOMPLETE: subagent reached budget without producing a verdict.",
      });
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 4) {
            // step=3 -> remaining === 2, but verdict is REVIEW INCOMPLETE (not PASS)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "ri4", name: "review", args: {} }],
            };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `ri${round}`, name: "browser_snapshot", args: {} }],
          };
        },
      };

      await agent.run("Inspect with incomplete review");
      assert(
        round === 6 && agent.turnOutcome === "max-iterations",
        `negative (REVIEW INCOMPLETE at remaining=2): no extra round granted (round=${round}, outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 4) NEGATIVE: Reviewer PASS when remaining > 2 -> NO extra round granted ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 6 }, ui);
      installStubTools(agent, {
        reviewOutput: "PASS: verified cleanly.",
      });
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            // step=0 -> remaining === 5 (> 2)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e1", name: "review", args: {} }],
            };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `e${round}`, name: "browser_snapshot", args: {} }],
          };
        },
      };

      await agent.run("Review early with plenty of remaining budget");
      assert(
        round === 6 && agent.turnOutcome === "max-iterations",
        `negative (Reviewer PASS at remaining=5 > 2): no extra round granted (round=${round}, outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 5) BOUNDEDNESS / ONE-SHOT REGRESSION: extra margin is granted ONCE and capped (<= +2) ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 6 }, ui);
      installStubTools(agent, {
        reviewOutput: "PASS: verified cleanly.",
      });
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 4 || round === 6) {
            // Second review call must NOT trigger a second bonus!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `b${round}`, name: "review", args: {} }],
            };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `b${round}`, name: "browser_snapshot", args: {} }],
          };
        },
      };

      await agent.run("Stubbornly keep running tools after review pass");
      assert(
        round >= 7 && round <= 8 && agent.turnOutcome === "max-iterations",
        `boundedness (one-shot +1..+2 cap): grants margin once at remaining=2 and still stops honestly at max-iterations (round=${round}, outcome=${agent.turnOutcome})`,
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

  console.log(`\nrca-session88-pkg16c.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
