/* Package 17 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for dup-call guard blocking legitimate browser_navigate reloads
 * (StagePass v3 live run 1707.88s: 3rd browser_navigate("http://127.0.0.1:8004/")
 * after edit + browser_click was blocked as "identical call already succeeded 2x"
 * with misleading "pip/read/list calls are idempotent" notice, preventing live
 * SQLite persistence reload verification).
 *
 * Tests:
 *  1. MANDATORY POSITIVE (StagePass scenario):
 *     browser_navigate #1 -> edit -> browser_navigate #2 -> browser_click -> browser_navigate #3
 *     MUST NOT be blocked; all 3 navigations execute and turn finishes as completed.
 *  2. POSITIVE (4 reloads across click/type/edit mutations):
 *     browser_navigate resets its duplicate count whenever intervening edit/write/
 *     browser_click/browser_type changes app or DOM state.
 *  3. BOUNDEDNESS / NEGATIVE (Pure back-to-back navigate churn):
 *     8 consecutive identical browser_navigate calls with NO intervening edit/click/type
 *     MUST still be bounded at interactive UI cap (6) and MUST NOT emit the misleading
 *     "pip/read/list calls are idempotent" message.
 *  4. REGRESSION (Idempotent list/read still capped at 2x):
 *     3 consecutive identical `list` calls with no intervening edits are still blocked
 *     on the 3rd call (count === 2).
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
  maxIterations: 14,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", browser: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg17a-"));
  setWorkspace(ws);

  try {
    /* ── 1) MANDATORY POSITIVE: nav #1 -> edit -> nav #2 -> click -> nav #3 (persistence reload) ── */
    {
      const htmlPath = path.join(ws, "index.html");
      fs.writeFileSync(htmlPath, "<button onclick=\"createEvent()\">Create</button>\n", "utf8");
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 12 }, ui);

      let navRuns = 0;
      agent.tools.set("browser_navigate", {
        spec: { name: "browser_navigate", description: "nav", parameters: {} },
        run: async (args) => {
          navRuns++;
          return { output: `navigated #${navRuns} to ${args.url}` };
        },
      });
      agent.tools.set("browser_click", {
        spec: { name: "browser_click", description: "click", parameters: {} },
        run: async () => ({ output: "clicked [0]" }),
      });
      agent.tools.set("browser_snapshot", {
        spec: { name: "browser_snapshot", description: "snap", parameters: {} },
        run: async () => ({
          output: "page: StagePass — http://127.0.0.1:8004/\n[0] button \"+ New Event\"\n\n[DOM HEALTH] OK",
          meta: { domHealthOk: true },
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
              toolCalls: [{ id: "t1", name: "read", args: { path: "index.html" } }],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "t2", name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } }],
            };
          }
          if (round === 3) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "t3",
                  name: "edit",
                  args: { path: "index.html", oldString: "createEvent()", newString: "doCreateEvent()" },
                },
              ],
            };
          }
          if (round === 4) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "t4", name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } }],
            };
          }
          if (round === 5) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "t5", name: "browser_click", args: { ref: "0" } }],
            };
          }
          if (round === 6) {
            // 3rd browser_navigate to SAME URL after edit + click to verify DB persistence!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "t6", name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } }],
            };
          }
          if (round === 7) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "t7", name: "browser_snapshot", args: {} }],
            };
          }
          return {
            content: "Reloaded after edit and click — data persisted cleanly.",
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Verify live UI reload after edit and button click");
      const skips = ui.statuses.filter((s) => /skip: identical call/i.test(s));
      assert(
        navRuns === 3 && skips.length === 0 && agent.turnOutcome === "completed",
        `MANDATORY POSITIVE: 3rd browser_navigate after edit + browser_click executes cleanly without dup-call block (navRuns=${navRuns}, skips=${skips.length}, outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 2) POSITIVE: 4 reloads separated by click / type / edit all succeed ── */
    {
      const f2 = path.join(ws, "app.js");
      fs.writeFileSync(f2, "const v = 1;\n", "utf8");
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 14 }, ui);

      let navRuns = 0;
      agent.tools.set("browser_navigate", {
        spec: { name: "browser_navigate", description: "nav", parameters: {} },
        run: async () => ({ output: `navigated #${++navRuns}` }),
      });
      agent.tools.set("browser_click", {
        spec: { name: "browser_click", description: "click", parameters: {} },
        run: async () => ({ output: "clicked" }),
      });
      agent.tools.set("browser_type", {
        spec: { name: "browser_type", description: "type", parameters: {} },
        run: async () => ({ output: "typed" }),
      });

      const seq = [
        { name: "read", args: { path: "app.js" } },
        { name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } },
        { name: "browser_click", args: { ref: "1" } },
        { name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } },
        { name: "browser_type", args: { ref: "2", text: "VIP" } },
        { name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } },
        { name: "edit", args: { path: "app.js", oldString: "const v = 1;", newString: "const v = 2;" } },
        { name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } },
      ];
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round <= seq.length) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `s${round}`, ...seq[round - 1] }],
            };
          }
          return { content: "All 4 reloads succeeded.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Test multiple reload cycles across click/type/edit");
      const skips = ui.statuses.filter((s) => /skip: identical call/i.test(s));
      assert(
        navRuns === 4 && skips.length === 0,
        `positive: 4 browser_navigate reloads across click/type/edit all execute (navRuns=${navRuns}, skips=${skips.length})`,
      );
    }

    /* ── 3) BOUNDEDNESS / NEGATIVE: pure back-to-back navigate churn still capped at 6 with UI message ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 10 }, ui);
      let navRuns = 0;
      agent.tools.set("browser_navigate", {
        spec: { name: "browser_navigate", description: "nav", parameters: {} },
        run: async () => ({ output: `navigated #${++navRuns}` }),
      });

      let round = 0;
      let lastToolErr = "";
      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          const last = msgs[msgs.length - 1];
          if (last && typeof last.content === "string" && last.content.includes("ERROR: this EXACT call")) {
            lastToolErr = last.content;
            return { content: "Stopping after block.", finishReason: "stop", toolCalls: [] };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `c${round}`, name: "browser_navigate", args: { url: "http://127.0.0.1:8004/" } }],
          };
        },
      };

      await agent.run("Navigate repeatedly without any intervening state change");
      assert(
        navRuns === 6 && lastToolErr.includes("ERROR: this EXACT call") && !/pip\/read\/list calls are idempotent/i.test(lastToolErr),
        `boundedness: pure back-to-back browser_navigate churn capped at 6 with UI hint (not pip/read/list) (navRuns=${navRuns}, err=${lastToolErr.slice(0, 140)})`,
      );
    }

    /* ── 4) REGRESSION: identical `list` calls with no edits STILL blocked at 2x ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 6 }, ui);
      let listRuns = 0;
      agent.tools.set("list", {
        spec: { name: "list", description: "list", parameters: {} },
        run: async () => ({ output: `files #${++listRuns}` }),
      });

      let round = 0;
      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          const last = msgs[msgs.length - 1];
          if (last && typeof last.content === "string" && last.content.includes("ERROR: this EXACT call")) {
            return { content: "Done.", finishReason: "stop", toolCalls: [] };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `l${round}`, name: "list", args: { path: "." } }],
          };
        },
      };

      await agent.run("List repeatedly");
      const skips = ui.statuses.filter((s) => /skip: identical call already succeeded 2×/i.test(s));
      assert(
        listRuns === 2 && skips.length === 1,
        `regression: identical list calls with no edits still blocked at 2x (listRuns=${listRuns}, skips=${skips.length})`,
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

  console.log(`\nrca-session88-pkg17a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
