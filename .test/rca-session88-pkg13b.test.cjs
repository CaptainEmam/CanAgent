/* Package 13 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for Completion Gate ordering (`18:58:05` - `18:59:21`):
 *
 * When a Web UI / Desktop GUI project has green tests and a browser_* / computer_*
 * tool fails (e.g. "CDP Session with given id not found."), and the model sends
 * a plain-text final summary:
 *  1. Real scenario: MUST enter uiGate (`[live UI verification required]`), NOT
 *     Advisory Mode (`advisory mode (explains instead of fixing)`). When the model
 *     then completes live UI verification (snapshot OK + click), the turn MUST finish
 *     with turnOutcome === "completed" (no stale hadPriorFailure Advisory hijack).
 *  2. Error discrimination: in a Web UI project, a pytest/bash failure MUST stay
 *     in Advisory Mode (NOT uiGate), whereas a browser_* failure routes to uiGate.
 *  3. Normal code Advisory Mode regression: pure backend project with failing pytest
 *     and plain-text explanation STILL triggers Advisory Mode as expected.
 *  4. Permanent browser failure: when browser_snapshot keeps failing and model tries
 *     to conclude without live UI proof, uiGate enforces bounded nudges (NO Advisory
 *     Mode hijack) and ends honestly with turnOutcome === "unverified" + clear warning.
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
  permissions: { bash: "allow", write: "allow", edit: "allow", computer: "allow", browser: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg13b-"));
  setWorkspace(ws);

  try {
    /* ── 1) Real 18:58 scenario: browser_snapshot CDP error → plain text → uiGate (NOT Advisory) → recover → completed ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      let snapCalls = 0;
      const stub = (name, fn) => agent.tools.set(name, { spec: { name, description: name, parameters: {} }, run: fn });
      stub("browser_navigate", async () => ({ output: "navigated: Team Tracker — http://127.0.0.1:8001/" }));
      stub("browser_snapshot", async () => {
        snapCalls++;
        if (snapCalls === 1) {
          throw new Error("CDP Session with given id not found.");
        }
        return {
          output: 'page: Team Tracker — http://127.0.0.1:8001/\n[1] button "Login"\n\n[DOM HEALTH] OK — 0 JS/console/network errors',
          meta: { domHealthOk: true },
        };
      });
      stub("browser_click", async () => ({ output: 'clicked [1] "Login" — run browser_snapshot to observe.' }));

      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n36 passed in 1.24s\nexit code: 0 (success)" }),
      });

      const htmlPath = path.join(ws, "frontend", "index.html");
      const testPath = path.join(ws, "tests", "test_api.py");
      let round = 0;
      let sawUiGateNudge = false;
      let sawAdvisoryNudge = false;

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          for (const m of msgs) {
            if (m.role === "user" && typeof m.content === "string") {
              if (m.content.includes("[live UI verification required]")) sawUiGateNudge = true;
              if (m.content.includes("did NOT issue an edit or write tool call to fix it")) sawAdvisoryNudge = true;
            }
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "w1", name: "write", args: { path: htmlPath, content: "<!doctype html><html><body><h1>Team Tracker</h1><button>Login</button></body></html>" } },
                { id: "w2", name: "write", args: { path: testPath, content: "def test_ok(): assert True\n" } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest tests/test_api.py -q" } }],
            };
          }
          if (round === 3) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "bn1", name: "browser_navigate", args: { url: "http://127.0.0.1:8001/" } }],
            };
          }
          if (round === 4) {
            // Exact 18:58:05 failure: browser_snapshot throws CDP Session with given id not found.
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "bs1", name: "browser_snapshot", args: {} }],
            };
          }
          if (round === 5) {
            // Exact 18:58:29 behavior: model emits plain-text Final Summary after CDP error.
            return {
              content: "All 36/36 backend tests passed and frontend is served on port 8001.",
              finishReason: "stop",
              toolCalls: [],
            };
          }
          if (round === 6) {
            // If redirected by uiGate (NOT Advisory), model retries browser_snapshot + click and succeeds!
            if (sawUiGateNudge) {
              return {
                content: "",
                finishReason: "tool_calls",
                toolCalls: [
                  { id: "bs2", name: "browser_snapshot", args: {} },
                  { id: "bc1", name: "browser_click", args: { ref: 1 } },
                ],
              };
            }
            // If hijacked by Advisory Mode, model keeps repeating summary (exact real trace behavior).
            return {
              content: "All 36/36 backend tests passed and frontend is served on port 8001 (no code edit needed).",
              finishReason: "stop",
              toolCalls: [],
            };
          }
          return {
            content: "Verified: 36/36 tests passed and live web UI snapshot + click verified cleanly.",
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Build Team Tracker web app with FastAPI and frontend index.html, run pytest, verify live.");
      assert(
        sawUiGateNudge === true,
        "pkg13b: browser_snapshot CDP error + plain text routes to uiGate ([live UI verification required])",
      );
      assert(
        sawAdvisoryNudge === false && !ui.warns.some((w) => w.includes("advisory mode")),
        `pkg13b: browser_snapshot CDP error does NOT trigger bogus Advisory Mode (warns=${JSON.stringify(ui.warns)})`,
      );
      assert(
        agent.turnOutcome === "completed",
        `pkg13b: after obeying uiGate and passing snapshot+click, turn finishes completed (got ${agent.turnOutcome})`,
      );
    }

    /* ── 2) Error discrimination in Web UI project: pytest error stays in Advisory Mode, NOT uiGate ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const stub = (name, fn) => agent.tools.set(name, { spec: { name, description: name, parameters: {} }, run: fn });
      stub("browser_navigate", async () => ({ output: "navigated ok" }));
      stub("browser_snapshot", async () => ({ output: "[DOM HEALTH] OK" }));

      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\nFAILED tests/test_web.py::test_auth - AssertionError: 403 != 200\n1 failed in 0.4s\nexit code: 1 (failed)" }),
      });

      const htmlPath2 = path.join(ws, "web2", "index.html");
      let round = 0;
      let sawAdvisory = false;
      let sawUiGate = false;

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          for (const m of msgs) {
            if (m.role === "user" && typeof m.content === "string") {
              if (m.content.includes("did NOT issue an edit or write tool call to fix it")) sawAdvisory = true;
              if (m.content.includes("[live UI verification required]")) sawUiGate = true;
            }
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w1", name: "write", args: { path: htmlPath2, content: "<!doctype html><html><body>Web2</body></html>" } }],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest tests/test_web.py -q" } }],
            };
          }
          // Model explains the pytest bug in plain text without editing code
          return {
            content: `The test failed because auth returned 403 instead of 200 (attempt ${round}). You should update auth.py.`,
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Build web2 index.html and run pytest");
      assert(
        sawAdvisory === true && ui.warns.some((w) => w.includes("advisory mode")),
        "pkg13b: pytest failure in a web-ui project STILL routes to Advisory Mode",
      );
      assert(
        sawUiGate === false,
        "pkg13b: pytest failure is NOT misrouted to uiGate",
      );
    }

    /* ── 3) Regression: pure backend code error STILL triggers Advisory Mode and ends unverified ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\nFAILED test_calc.py::test_add - AssertionError: 3 != 4\nexit code: 1 (failed)" }),
      });
      const pyPath = path.join(ws, "calc.py");
      let round = 0;

      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w1", name: "write", args: { path: pyPath, content: "def add(a, b): return a - b\n" } }],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest test_calc.py" } }],
            };
          }
          return {
            content: `Explanation ${round}: add() subtracts instead of adding; change - to +. `,
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Create calc.py and run pytest");
      assert(
        ui.warns.some((w) => w.includes("advisory mode (explains instead of fixing)")),
        "pkg13b regression: pure backend pytest failure still triggers Advisory Mode",
      );
      assert(
        agent.turnOutcome === "unverified",
        `pkg13b regression: ignoring Advisory Mode ends honestly as unverified (got ${agent.turnOutcome})`,
      );
    }

    /* ── 4) Permanent browser failure → bounded uiGate nudges, NO Advisory hijack, turnOutcome="unverified" + clear warn ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const stub = (name, fn) => agent.tools.set(name, { spec: { name, description: name, parameters: {} }, run: fn });
      stub("browser_navigate", async () => ({ output: "navigated: App — http://127.0.0.1:8001/" }));
      stub("browser_snapshot", async () => {
        throw new Error("CDP Session with given id not found.");
      });

      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n36 passed in 0.8s\nexit code: 0 (success)" }),
      });

      const htmlPath3 = path.join(ws, "web3", "index.html");
      let round = 0;

      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "w1", name: "write", args: { path: htmlPath3, content: "<!doctype html><html><body>Web3</body></html>" } },
                { id: "b1", name: "bash", args: { command: "python -m pytest -q" } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "bn1", name: "browser_navigate", args: { url: "http://127.0.0.1:8001/" } },
                { id: "bs1", name: "browser_snapshot", args: {} },
              ],
            };
          }
          // Model tries to conclude despite persistent browser failure
          return {
            content: `Summary attempt ${round}: backend tests passed, browser snapshot unavailable.`,
            finishReason: "stop",
            toolCalls: [],
          };
        },
      };

      await agent.run("Build web3 index.html, run pytest, verify live in browser");
      assert(
        !ui.warns.some((w) => w.includes("advisory mode")),
        `pkg13b: permanent browser failure NEVER triggers Advisory Mode (warns=${JSON.stringify(ui.warns)})`,
      );
      assert(
        ui.warns.filter((w) => w.includes("live web-ui E2E verification incomplete")).length === 2,
        `pkg13b: permanent browser failure sends strictly 2 uiGate nudges (got ${ui.warns.filter((w) => w.includes("live web-ui E2E verification incomplete")).length})`,
      );
      assert(
        agent.turnOutcome === "unverified" &&
          ui.warns.some((w) => /live web-ui E2E verification.*unverified|could not be verified/i.test(w)),
        `pkg13b: permanent browser failure ends with turnOutcome=unverified and clear warning (outcome=${agent.turnOutcome}, warns=${JSON.stringify(ui.warns)})`,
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

  console.log(`\nrca-session88-pkg13b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
