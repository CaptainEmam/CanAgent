/* ═══════════════════════════════════════════════════════════════════════════
 * Deep RCA Phase 3B Regression Tests (E2E #2 Root-Cause Fixes)
 * Covers:
 *   1. Canonical `callSignature` key-order normalization (nested & flat args)
 *   2. Real live browser `browser_type`:
 *      - preserves focus after `browser_click` on 2nd input when `ref` omitted
 *      - returns truthful target + value feedback (`into input#amount (value="50")`)
 *      - redacts password/sensitive fields (`(value redacted)`)
 *      - handles string `"submit": "false"` without pressing Enter or lying "+ Enter"
 *      - clicking a `<label for="...">` ref focuses its linked input and types cleanly
 *   3. Reality-aware `dupOrEchoLoopStreak >= 4` exit:
 *      - upgrades to `completed` when verified green on disk (0 edits since)
 *      - stays `unverified` when verification is NOT green
 *   4. Bounded post-READY_TO_DELIVER interactive UI churn cap (6 rounds allowed,
 *      then READY_TO_DELIVER nudge + clean completion).
 * Author: CanAgent
 * ═══════════════════════════════════════════════════════════════════════════ */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { callSignature } = require("../dist/agent/toolparse.js");
const { Agent } = require("../dist/agent/agent.js");
const { makeBrowserTools, shutdownBrowser } = require("../dist/plugins/browser/tools.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
}

function mkUi() {
  return {
    warns: [],
    statuses: [],
    errors: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus(m) { this.statuses.push(String(m)); },
    toolDone() {},
    toolError(n, e) { this.errors.push(`${n}: ${e}`); },
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

const baseCfg = {
  model: "generic-local-model",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 25,
  nativeTools: true,
  adaptiveThinking: false,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", browser: "allow" },
};

(async () => {
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-phase3b-"));
  setWorkspace(ws);

  try {
    /* ── 1) Canonical callSignature key-order normalization ── */
    {
      const sig1 = callSignature({ name: "browser_type", args: { text: "Grocery shopping", ref: "1" } });
      const sig2 = callSignature({ name: "browser_type", args: { ref: "1", text: "Grocery shopping" } });
      assert(sig1 === sig2, `callSignature: key-order invariant (${sig1})`);

      const sigNested1 = callSignature({ name: "custom", args: { b: { y: 2, x: 1 }, a: [1, { d: 4, c: 3 }] } });
      const sigNested2 = callSignature({ name: "custom", args: { a: [1, { c: 3, d: 4 }], b: { x: 1, y: 2 } } });
      assert(sigNested1 === sigNested2, "callSignature: nested objects canonicalized identically");

      const sigDiff = callSignature({ name: "browser_type", args: { ref: "2", text: "Grocery shopping" } });
      assert(sig1 !== sigDiff, "callSignature: different values still produce distinct signatures");
    }

    /* ── 2) Live browser_type: focus preservation, label ref, value confirmation, F12 redaction, submit="false" ── */
    {
      const html = `<!doctype html><html><head><title>Form Focus Test</title></head><body>
        <form id="f" onsubmit="event.preventDefault(); document.getElementById('submitted').textContent='SUBMITTED';">
          <label for="txn-title">Title</label>
          <input id="txn-title" type="text" placeholder="Title" />
          <label for="txn-amount">Amount</label>
          <input id="txn-amount" type="number" placeholder="0.00" />
          <label for="secret-pw">Password</label>
          <input id="secret-pw" type="password" placeholder="Secret" />
          <button type="submit">Go</button>
        </form>
        <div id="submitted">IDLE</div>
      </body></html>`;
      const srv = http.createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
      });
      await new Promise((r) => srv.listen(0, "127.0.0.1", r));
      const port = srv.address().port;
      const url = `http://127.0.0.1:${port}/`;

      const tools = makeBrowserTools({
        headless: () => true,
        workspace: () => ws,
        engine: () => "stealth",
        cdpEndpoint: () => "http://127.0.0.1:9222",
      });
      const byName = (n) => tools.find((t) => t.spec.name === n);
      const ctx = { cwd: ws, workspace: ws };

      try {
        await byName("browser_navigate").run({ url }, ctx);
        const snap = await byName("browser_snapshot").run({}, ctx);
        const titleLabelM = /\[(\d+)\] label "Title"/.exec(snap.output);
        const titleInputM = /\[(\d+)\] input "Title"/.exec(snap.output);
        const amountInputM = /\[(\d+)\] input "0\.00"/.exec(snap.output);
        const pwInputM = /\[(\d+)\] input "Secret"/.exec(snap.output);
        assert(!!titleInputM && !!amountInputM && !!pwInputM, `snapshot found inputs (title=${titleInputM?.[1]}, amount=${amountInputM?.[1]}, pw=${pwInputM?.[1]})`);

        // (a) Type into title via its <label> ref with string submit="false"
        const labelRef = titleLabelM ? Number(titleLabelM[1]) : Number(titleInputM[1]);
        const r1 = await byName("browser_type").run({ ref: labelRef, text: "Grocery shopping", submit: "false" }, ctx);
        assert(
          r1.output.includes("input#txn-title") &&
            r1.output.includes('value="Grocery shopping"') &&
            !r1.output.includes("+ Enter"),
          `browser_type label-ref + submit="false": truthful feedback without false + Enter (got: ${r1.output})`,
        );

        // (b) Click 2nd input (#txn-amount) then call browser_type WITHOUT ref -> MUST stay on #txn-amount!
        await byName("browser_click").run({ ref: Number(amountInputM[1]) }, ctx);
        const r2 = await byName("browser_type").run({ text: "50" }, ctx);
        assert(
          r2.output.includes("input#txn-amount") && r2.output.includes('value="50"'),
          `browser_type without ref preserves browser_click focus on #txn-amount (got: ${r2.output})`,
        );

        // Verify #txn-title was NOT overwritten by "50"!
        const aTitle = await byName("browser_assert").run({ selector: "#txn-title", value: "Grocery shopping" }, ctx);
        const aAmt = await byName("browser_assert").run({ selector: "#txn-amount", value: "50" }, ctx);
        const aSub = await byName("browser_assert").run({ text: "IDLE" }, ctx);
        assert(aTitle.output.startsWith("ASSERT PASS"), `title input preserved "Grocery shopping" (${aTitle.output})`);
        assert(aAmt.output.startsWith("ASSERT PASS"), `amount input received "50" (${aAmt.output})`);
        assert(aSub.output.startsWith("ASSERT PASS"), `submit="false" did NOT submit form (${aSub.output})`);

        // (c) F12 password redaction
        const rPw = await byName("browser_type").run({ ref: Number(pwInputM[1]), text: "SuperSecret99!" }, ctx);
        assert(
          rPw.output.includes("value redacted") && !rPw.output.includes("SuperSecret99!"),
          `browser_type redacts password field value (got: ${rPw.output})`,
        );
      } finally {
        shutdownBrowser();
        srv.close();
      }
    }

    /* ── 3) Reality-aware dupOrEchoLoopStreak >= 4: green on disk -> completed; red -> unverified ── */
    {
      const modPath = path.join(ws, "calc.py");
      fs.writeFileSync(modPath, "def add(a, b):\n    return a + b\n", "utf8");

      // Case A: verified green on disk, then 4 consecutive blocked dup rounds -> completed!
      const uiGreen = mkUi();
      const agentGreen = new Agent(baseCfg, uiGreen);
      agentGreen.tools.set("bash", {
        spec: { name: "bash", description: "bash", parameters: {} },
        run: async () => ({ output: "exit code: 0 (success)\n3 passed in 0.05s" }),
      });
      agentGreen.tools.set("read", {
        spec: { name: "read", description: "read", parameters: {} },
        run: async () => ({ output: "def add(a, b): return a + b" }),
      });
      let turn = 0;
      const scriptGreen = [
        // R1: write
        { text: "", toolCalls: [{ id: "g1", name: "write", args: { path: modPath, content: "def add(a, b):\n    return a + b\n" } }] },
        // R2-R3: echo ok reaches successCap=2 BEFORE pytest (pytest does not reset bash successSig)
        { text: "", toolCalls: [{ id: "g2", name: "bash", args: { command: "echo ok" } }] },
        { text: "", toolCalls: [{ id: "g3", name: "bash", args: { command: "echo ok" } }] },
        // R4: pytest passes -> GREEN on disk (enters READY_TO_DELIVER, postReadyToolRounds=0)
        { text: "", toolCalls: [{ id: "g4", name: "bash", args: { command: "pytest -v" } }] },
        // R5-R8: 4 consecutive blocked dup rounds -> dupOrEchoLoopStreak hits 4 BEFORE postReadyToolRounds hits 5!
        { text: "", toolCalls: [{ id: "g5", name: "bash", args: { command: "echo ok" } }] },
        { text: "", toolCalls: [{ id: "g6", name: "bash", args: { command: "echo ok" } }] },
        { text: "", toolCalls: [{ id: "g7", name: "bash", args: { command: "echo ok" } }] },
        { text: "", toolCalls: [{ id: "g8", name: "bash", args: { command: "echo ok" } }] },
      ];
      agentGreen.provider = {
        chatTools: async () => {
          const s = scriptGreen[turn++] ?? { text: "Done.", toolCalls: [] };
          return { text: s.text, reasoning: "", toolCalls: s.toolCalls, finishReason: "stop" };
        },
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest() {},
      };
      await agentGreen.run("Build calc.py and test it");
      assert(
        agentGreen.turnOutcome === "completed",
        `reality-aware dup loop exit: green on disk -> completed (got outcome=${agentGreen.turnOutcome})`,
      );

      // Case B: NEVER verified green, 4 consecutive blocked dup rounds -> unverified!
      const uiRed = mkUi();
      const agentRed = new Agent(baseCfg, uiRed);
      agentRed.tools.set("bash", {
        spec: { name: "bash", description: "bash", parameters: {} },
        run: async () => ({ output: "hello" }),
      });
      let turnRed = 0;
      const scriptRed = [
        { text: "", toolCalls: [{ id: "r1", name: "bash", args: { command: "echo hello" } }] },
        { text: "", toolCalls: [{ id: "r2", name: "bash", args: { command: "echo hello" } }] },
        { text: "", toolCalls: [{ id: "r3", name: "bash", args: { command: "echo hello" } }] },
        { text: "", toolCalls: [{ id: "r4", name: "bash", args: { command: "echo hello" } }] },
        { text: "", toolCalls: [{ id: "r5", name: "bash", args: { command: "echo hello" } }] },
        { text: "", toolCalls: [{ id: "r6", name: "bash", args: { command: "echo hello" } }] },
      ];
      agentRed.provider = {
        chatTools: async () => {
          const s = scriptRed[turnRed++] ?? { text: "Done.", toolCalls: [] };
          return { text: s.text, reasoning: "", toolCalls: s.toolCalls, finishReason: "stop" };
        },
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest() {},
      };
      await agentRed.run("Run echo hello");
      assert(
        agentRed.turnOutcome === "unverified",
        `reality-aware dup loop exit: unverified task stays unverified (got outcome=${agentRed.turnOutcome})`,
      );
    }

    /* ── 4) Bounded post-READY_TO_DELIVER browser churn stops cleanly (no 34-round loop) ── */
    {
      const appPath = path.join(ws, "web_app.py");
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 25 }, ui);
      agent.tools.set("bash", {
        spec: { name: "bash", description: "bash", parameters: {} },
        run: async () => ({ output: "exit code: 0 (success)\n5 passed in 0.10s" }),
      });
      agent.tools.set("browser_navigate", {
        spec: { name: "browser_navigate", description: "nav", parameters: {} },
        run: async () => ({ output: "navigated: App — http://127.0.0.1:8000" }),
      });
      agent.tools.set("browser_snapshot", {
        spec: { name: "browser_snapshot", description: "snap", parameters: {} },
        run: async () => ({ output: "page: App\n[1] input\n[DOM HEALTH] OK", meta: { domHealthOk: true } }),
      });
      agent.tools.set("browser_click", {
        spec: { name: "browser_click", description: "click", parameters: {} },
        run: async (a) => ({ output: `clicked [${a.ref}]` }),
      });

      let step = 0;
      agent.provider = {
        chatTools: async () => {
          step++;
          if (step === 1) {
            return {
              text: "",
              reasoning: "",
              toolCalls: [{ id: "b1", name: "write", args: { path: appPath, content: "from flask import Flask, render_template\napp = Flask(__name__)\ndef home(): return render_template('index.html')\n" } }],
              finishReason: "stop",
            };
          }
          if (step === 2) {
            return { text: "", reasoning: "", toolCalls: [{ id: "b2", name: "bash", args: { command: "pytest -v" } }], finishReason: "stop" };
          }
          if (step === 3) {
            return { text: "", reasoning: "", toolCalls: [{ id: "b3", name: "browser_navigate", args: { url: "http://127.0.0.1:8000" } }], finishReason: "stop" };
          }
          if (step === 4) {
            return { text: "", reasoning: "", toolCalls: [{ id: "b4", name: "browser_snapshot", args: {} }], finishReason: "stop" };
          }
          // Step 5+: keep issuing distinct browser_click refs indefinitely after live web-ui E2E passed!
          return {
            text: "",
            reasoning: "",
            toolCalls: [{ id: `bc${step}`, name: "browser_click", args: { ref: String(step) } }],
            finishReason: "stop",
          };
        },
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest() {},
      };

      await agent.run("Build Flask web_app.py and verify live");
      assert(
        agent.turnOutcome === "completed" && step <= 17,
        `bounded post-ready UI churn: stopped cleanly as completed in ${step} rounds (outcome=${agent.turnOutcome})`,
      );
      assert(
        ui.warns.some((w) => w.includes("directed to deliver final summary")),
        "bounded post-ready UI churn emitted READY_TO_DELIVER delivery nudge",
      );
    }
  } finally {
    setWorkspace(prevCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nPhase 3B tests: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
