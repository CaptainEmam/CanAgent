/* Books Library Session Deep-Dive Fixes — End-to-End Regression Suite
 * Verifies all 5 root-cause fixes from the Desktop/88 Books Library session audit:
 *  1) Evidence: bare `SyntaxError:` (even masked by `|| echo` exit 0) fails
 *     `verificationOutputOk`, and `[DOM HEALTH] ISSUES DETECTED` is a real
 *     round failure in `roundHasFailureSig` & `currentRoundFailedSig`.
 *  2) UiVerificationGate: `WARNING:` / `ERROR:` on `browser_click`/`browser_type`
 *     resets `interacted=false` and `logClean=false` so broken interactions never
 *     satisfy live UI verification or trigger premature READY_TO_DELIVER.
 *  3) Agent write-lock & thinking suppression:
 *     - Web UI sibling files (`js/app.js`, `js/ui.js`, `styles.css`, `js/data.js`)
 *       are NEVER locked by `py_compile`/`node -c` while live browser E2E is pending.
 *     - `[DOM HEALTH] ISSUES DETECTED` clears `verifiedFiles` and allows edits
 *       with zero `FILE LOCKED` / `TASK COMPLETE (supervisor)` false stops.
 *     - Repeated identical `browser_click` or `WARNING:` rounds keep thinking ENABLED.
 *  4) Context hygiene & web contracts:
 *     - `buildRoundBase` keeps multi-file writes verbatim below 65% of `tokenBudget`
 *       (zero cross-file amnesia, byte-identical KV prefix), and compresses once >65%.
 *     - `extractCompactOutline` & `buildSessionContractMap` extract HTML `#id`/`.class`,
 *       CSS theme/class selectors, and JS `const`/IIFE/`window.*` exports.
 *  5) Live headless browser occlusion diagnostics:
 *     - Clicking or typing into an `<input>` covered by an unstyled giant `<svg>`
 *       returns a clear `ERROR: ... intercepted by <svg.header__search-icon>`!
 *     - Clicking a `<button>` that legitimately contains a child `<svg>`/`<span>`
 *       succeeds normally without false occlusion. */
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { Agent } = require("../dist/agent/agent.js");
const { verificationOutputOk, roundHasFailureSig, currentRoundFailedSig } = require("../dist/agent/evidence.js");
const { UiVerificationGate } = require("../dist/agent/ui-verify-gate.js");
const {
  buildRoundBase,
  extractCompactOutline,
  buildSessionContractMap,
  WIRE_COMPRESS_TRIGGER_RATIO,
} = require("../dist/agent/round-context.js");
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
    console.error("FAIL  " + msg);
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
    taskPlanUpdated() {},
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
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
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-books-rca-"));
  setWorkspace(ws);

  try {
    /* ── 1) Evidence: bare SyntaxError + [DOM HEALTH] ISSUES DETECTED ── */
    {
      const pyCompileMasked =
        'stdout:\n  File "index.html", line 6\n    <title>BookShelf — Library</title>\nSyntaxError: invalid character\nexit code: 0 (success)';
      assert(
        verificationOutputOk(pyCompileMasked) === false,
        "1a: verificationOutputOk rejects bare SyntaxError even when || echo forced exit 0",
      );

      const domBad =
        "page: BookShelf\n[0] a \"BookShelf\"\n\n[DOM HEALTH] ISSUES DETECTED:\n- JS/Console errors (1): ReferenceError: getBooks is not defined (line 49)";
      assert(roundHasFailureSig([domBad]) === true, "1b: roundHasFailureSig treats [DOM HEALTH] ISSUES DETECTED as failure");
      assert(currentRoundFailedSig([domBad]) === true, "1c: currentRoundFailedSig treats [DOM HEALTH] ISSUES DETECTED as failure");
    }

    /* ── 2) UiVerificationGate: browser WARNING/ERROR invalidates interaction ── */
    {
      const gate = new UiVerificationGate();
      const opts = { surface: "web-ui", entryFile: "index.html", hasComputerPlugin: false, hasBrowserPlugin: true };
      gate.observeRound([{ name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } }], ["navigated: BookShelf — http://127.0.0.1:8123/"], opts);
      gate.observeRound([{ name: "browser_snapshot", args: {} }], ["page: BookShelf\n\n[DOM HEALTH] OK — 0 JS/console/network errors"], opts);
      gate.observeRound([{ name: "browser_click", args: { ref: "1" } }], ['clicked [1] "Search"'], opts);
      assert(gate.isSatisfied("web-ui", false, true) === true, "2a: clean navigate + snapshot + click satisfies web-ui gate");

      // Now browser_type emits WARNING (activeElement was <body>) -> MUST clear interacted & logClean!
      gate.observeRound(
        [{ name: "browser_type", args: { ref: "1", text: "1984" } }],
        ['WARNING: typed 4 chars, but activeElement was <body> (not an editable input/textarea)'],
        opts,
      );
      assert(gate.isSatisfied("web-ui", false, true) === false, "2b: browser_type WARNING invalidates web-ui gate");

      // Occluded browser_click ERROR also keeps gate unsatisfied
      gate.resetTurn();
      gate.observeRound([{ name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } }], ["navigated: BookShelf — http://127.0.0.1:8123/"], opts);
      gate.observeRound([{ name: "browser_snapshot", args: {} }], ["page: BookShelf\n\n[DOM HEALTH] OK — 0 JS/console/network errors"], opts);
      gate.observeRound(
        [{ name: "browser_click", args: { ref: "1" } }],
        ['ERROR: click on [1] <input> "Search" was intercepted by <svg.header__search-icon> (1200x800px)'],
        opts,
      );
      assert(gate.isSatisfied("web-ui", false, true) === false, "2c: occluded browser_click ERROR does NOT satisfy web-ui gate");
    }

    /* ── 3) Agent E2E: web sibling files NOT falsely locked + repeated/warning browser rounds keep thinking enabled ── */
    {
      const caseDir = path.join(ws, "web-lock-e2e");
      fs.mkdirSync(path.join(caseDir, "js"), { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const htmlPath = path.join(caseDir, "index.html");
      const appPath = path.join(caseDir, "js", "app.js");
      const uiPath = path.join(caseDir, "js", "ui.js");

      agent.tools.set("bash", {
        spec: { name: "bash", description: "bash", parameters: {} },
        run: async (args) => {
          const cmd = String(args.command || "");
          if (cmd.includes("py_compile")) {
            return { output: 'stdout:\nSyntaxError: invalid character\nexit code: 0 (success)' };
          }
          return { output: "stdout:\nok\nexit code: 0 (success)" };
        },
      });
      let snapIdx = 0;
      agent.tools.set("browser_navigate", {
        spec: { name: "browser_navigate", description: "nav", parameters: {} },
        run: async () => ({ output: "navigated: BookShelf — http://127.0.0.1:8123/" }),
      });
      agent.tools.set("browser_snapshot", {
        spec: { name: "browser_snapshot", description: "snap", parameters: {} },
        run: async () => {
          snapIdx++;
          if (snapIdx === 1) {
            return { output: "page: BookShelf\n\n[DOM HEALTH] ISSUES DETECTED:\n- JS/Console errors (1): ReferenceError: getBooks is not defined" };
          }
          return { output: "page: BookShelf\n[1] input \"Search\"\n\n[DOM HEALTH] OK — 0 JS/console/network errors" };
        },
      });
      agent.tools.set("browser_click", {
        spec: { name: "browser_click", description: "click", parameters: {} },
        run: async () => ({ output: 'clicked [1] "Search"' }),
      });
      agent.tools.set("browser_type", {
        spec: { name: "browser_type", description: "type", parameters: {} },
        run: async () => ({ output: 'WARNING: typed 4 chars, but activeElement was <body>' }),
      });

      let round = 0;
      let pendingSuppressed = false;
      const suppressedByRound = [];
      let sawFileLocked = false;
      agent.provider = {
        suppressThinkingForNextRequest() { pendingSuppressed = true; },
        chatTools: async (msgs) => {
          round++;
          suppressedByRound.push({ round, suppressed: pendingSuppressed });
          pendingSuppressed = false;
          const last = msgs[msgs.length - 1]?.content || "";
          if (last.includes("FILE LOCKED") || last.includes("TASK COMPLETE (supervisor)")) {
            sawFileLocked = true;
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "p1", name: "plan", args: { objective: "Build BookShelf", files: "index.html: pending, js/app.js: pending, js/ui.js: pending", next_step: "Write files" } },
                { id: "w1", name: "write", args: { path: htmlPath, content: '<!doctype html><html><body><div id="book-grid"></div></body></html>\n' } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "w2", name: "write", args: { path: appPath, content: "const x = 1;\n" } },
                { id: "w3", name: "write", args: { path: uiPath, content: "const y = 1;\n" } },
              ],
            };
          }
          if (round === 3) {
            // Exact Books Library round 38: node -c + masked py_compile
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "b1", name: "bash", args: { command: "node -c js\\app.js && node -c js\\ui.js" } },
                { id: "b2", name: "bash", args: { command: 'python -m py_compile index.html 2>&1 || echo "skip"' } },
              ],
            };
          }
          if (round === 4) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "n1", name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } },
                { id: "s1", name: "browser_snapshot", args: {} },
              ],
            };
          }
          if (round === 5) {
            // Must be able to edit BOTH js/app.js and js/ui.js without hitting FILE LOCKED!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "e1", name: "edit", args: { path: appPath, oldString: "const x = 1;", newString: "const x = 2;" } },
                { id: "e2", name: "edit", args: { path: uiPath, oldString: "const y = 1;", newString: "const y = 2;" } },
              ],
            };
          }
          if (round === 6) {
            // Re-navigate & re-snapshot cleanly after code edit -> passes uiGate on round 7
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "n2", name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } },
                { id: "s2", name: "browser_snapshot", args: {} },
              ],
            };
          }
          if (round === 7) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "c1", name: "browser_click", args: { ref: "1" } }],
            };
          }
          if (round === 8) {
            // Repeat IDENTICAL click -> round 9 MUST NOT suppress thinking!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "c2", name: "browser_click", args: { ref: "1" } }],
            };
          }
          if (round === 9) {
            // browser_type emits WARNING -> round 10 MUST NOT suppress thinking!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "t1", name: "browser_type", args: { ref: "1", text: "1984" } }],
            };
          }
          return { content: "Fixed and tested.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build BookShelf web app");
      const at = (r) => suppressedByRound.find((x) => x.round === r)?.suppressed;
      assert(!sawFileLocked, "3a: sibling JS files (app.js, ui.js) NEVER hit FILE LOCKED while live web UI E2E is pending/failing");
      assert(fs.readFileSync(appPath, "utf8").includes("const x = 2;"), "3b: edit to js/app.js actually landed on disk");
      assert(fs.readFileSync(uiPath, "utf8").includes("const y = 2;"), "3c: edit to js/ui.js actually landed on disk");
      assert(at(9) === false, `3d: repeated identical browser_click keeps thinking ENABLED (round9.suppressed=${at(9)})`);
      assert(at(10) === false, `3e: browser_type WARNING keeps thinking ENABLED (round10.suppressed=${at(10)})`);
      setWorkspace(ws);
    }

    /* ── 4) Context hygiene (65% budget gate) + HTML/CSS/JS contract outlines ── */
    {
      const htmlSrc =
        '<!doctype html><html><body><header class="header__inner"><input id="search-input" class="header__search-input"><button id="theme-toggle"></button></header><div id="book-grid"></div></body></html>\n';
      const cssSrc =
        '/* theme */\n[data-theme="dark"] { --bg: #111; }\n.header-inner { display: flex; }\n.book-grid { display: grid; }\n';
      const jsDataSrc = 'const BOOKS = [\n  { id: 1, title: "1984" }\n];\nfunction getBooks() { return BOOKS; }\n';
      const jsUiSrc =
        'const UI = (() => {\n  function renderBookCard() {}\n  function renderGenreFilters() {}\n  return { renderBookCard, renderGenreFilters };\n})();\nwindow.appState = {};\n';

      const htmlOutline = extractCompactOutline(htmlSrc, "index.html");
      const cssOutline = extractCompactOutline(cssSrc, "styles.css");
      const dataOutline = extractCompactOutline(jsDataSrc, "js/data.js");
      const uiOutline = extractCompactOutline(jsUiSrc, "js/ui.js");

      assert(htmlOutline.includes("#search-input") && htmlOutline.includes(".header__inner"), `4a: HTML outline captures IDs & classes (${htmlOutline})`);
      assert(cssOutline.includes('[data-theme="dark"]') && cssOutline.includes(".header-inner"), `4b: CSS outline captures theme & class selectors (${cssOutline})`);
      assert(dataOutline.includes("const BOOKS") && dataOutline.includes("function getBooks"), `4c: JS data outline captures const array & function (${dataOutline})`);
      assert(
        uiOutline.includes("const UI") && uiOutline.includes("window.appState") && uiOutline.includes("renderGenreFilters"),
        `4d: JS UI outline captures IIFE, return keys & window export (${uiOutline})`,
      );

      // buildSessionContractMap now includes index.html and styles.css too
      const cDir = path.join(ws, "contracts");
      fs.mkdirSync(path.join(cDir, "js"), { recursive: true });
      fs.writeFileSync(path.join(cDir, "index.html"), htmlSrc, "utf8");
      fs.writeFileSync(path.join(cDir, "styles.css"), cssSrc, "utf8");
      fs.writeFileSync(path.join(cDir, "js", "ui.js"), jsUiSrc, "utf8");
      const cmap = buildSessionContractMap(
        new Map([
          ["index.html", "created"],
          ["styles.css", "created"],
          ["js/ui.js", "created"],
        ]),
        cDir,
      );
      assert(
        cmap.includes("index.html:") && cmap.includes("styles.css:") && cmap.includes("js/ui.js:"),
        "4e: buildSessionContractMap includes HTML, CSS, and vanilla JS modules",
      );

      // Budget-gated wire compression in buildRoundBase
      const bigFile = "function item() { return 1; }\n".repeat(200); // ~6000 chars (~1500 tokens)
      const hist = [
        { role: "system", content: "SYS" },
        { role: "user", content: "Build site" },
        { role: "assistant", content: "", toolCalls: [{ id: "w1", name: "write", args: { path: "index.html", content: bigFile } }] },
        { role: "tool", tool_call_id: "w1", content: '<mresult tool="write">\nCreated index.html\n</mresult>' },
        { role: "assistant", content: "", toolCalls: [{ id: "p1", name: "plan", args: { objective: "x", files: "index.html: created", next_step: "css" } }] },
        { role: "tool", tool_call_id: "p1", content: '<mresult tool="plan">\ntask state updated\n</mresult>' },
      ];
      const fit = async (h) => h.slice();
      const underBudget = await buildRoundBase({
        history: hist,
        emergencyWindow: false,
        turnToolCalls: 2,
        sessionFiles: new Map(),
        taskState: null,
        anchor: "",
        tokenBudget: 50_000, // raw is ~1600 tokens << 65% of 50,000
        fitToBudget: fit,
      });
      assert(
        underBudget[2].toolCalls[0].args.content === bigFile,
        `4f: buildRoundBase keeps old write VERBATIM below ${Math.round(WIRE_COMPRESS_TRIGGER_RATIO * 100)}% budget`,
      );

      const overBudget = await buildRoundBase({
        history: hist,
        emergencyWindow: false,
        turnToolCalls: 2,
        sessionFiles: new Map(),
        taskState: null,
        anchor: "",
        tokenBudget: 1_600, // raw ~1600 tokens > 88% of 1600 (1408)
        fitToBudget: fit,
      });
      assert(
        overBudget[2].toolCalls[0].args.content.includes("omitted from older turn"),
        `4g: buildRoundBase compresses old write cleanly once history exceeds ${Math.round(WIRE_COMPRESS_TRIGGER_RATIO * 100)}% of tokenBudget`,
      );
    }

    /* ── 5) Live headless Chromium: SVG occlusion diagnostic vs normal nested SVG button ── */
    {
      const OCCLUDED_PAGE = `<!doctype html><html><head><title>Occluded Search Test</title><style>
        body { margin: 0; }
        .wrap { position: relative; width: 400px; height: 200px; }
        #search-input { position: absolute; left: 20px; top: 20px; width: 220px; height: 32px; z-index: 1; }
        .header__search-icon { position: absolute; left: 0; top: 0; width: 400px; height: 200px; z-index: 5; }
        #ok-btn { position: fixed; left: 20px; top: 260px; width: 140px; height: 40px; }
        #ok-btn svg { width: 16px; height: 16px; }
      </style></head><body>
        <div class="wrap">
          <svg class="header__search-icon" viewBox="0 0 24 24" fill="rgba(0,0,0,0.2)">
            <circle cx="12" cy="12" r="10"/>
          </svg>
          <input type="text" id="search-input" placeholder="Search books">
        </div>
        <button id="ok-btn" onclick="document.getElementById('status').textContent='clicked-ok'">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>
          <span>Catalog</span>
        </button>
        <p id="status">idle</p>
      </body></html>`;

      const server = http.createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(OCCLUDED_PAGE);
      });
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      const port = server.address().port;
      const bws = path.join(ws, "browser-occ");
      fs.mkdirSync(bws, { recursive: true });
      const prevKey = process.env.CANAGENT_INSTALL_KEY;
      if (!prevKey) process.env.CANAGENT_INSTALL_KEY = path.join(bws, ".install-data", "install.key");
      const tools = makeBrowserTools({
        headless: () => true,
        workspace: () => bws,
        engine: () => "stealth",
        cdpEndpoint: () => "http://localhost:9222",
      });
      const byName = (n) => tools.find((t) => t.spec.name === n);
      try {
        await byName("browser_navigate").run({ url: `http://127.0.0.1:${port}/` }, {});
        const snap = await byName("browser_snapshot").run({}, {});
        const inpM = /\[(\d+)\] input/.exec(snap.output);
        const btnM = /\[(\d+)\] button "Catalog"/.exec(snap.output);
        assert(Boolean(inpM && btnM), `5a: snapshot found occluded input & normal button`);
        if (inpM && btnM) {
          const clickOcc = await byName("browser_click").run({ ref: Number(inpM[1]) }, {});
          assert(
            clickOcc.output.startsWith("ERROR:") &&
              clickOcc.output.includes("intercepted by") &&
              clickOcc.output.includes("svg.header__search-icon"),
            `5b: browser_click reports SVG occlusion clearly (got: ${clickOcc.output})`,
          );

          const typeOcc = await byName("browser_type").run({ ref: Number(inpM[1]), text: "1984" }, {});
          assert(
            typeOcc.output.startsWith("ERROR:") &&
              typeOcc.output.includes("intercepted by") &&
              typeOcc.output.includes("svg.header__search-icon"),
            `5c: browser_type reports SVG occlusion as ERROR instead of misleading WARNING (got: ${typeOcc.output})`,
          );

          const clickOk = await byName("browser_click").run({ ref: Number(btnM[1]) }, {});
          assert(
            clickOk.output.startsWith("clicked"),
            `5d: button containing nested <svg>+<span> clicks cleanly without false occlusion (got: ${clickOk.output})`,
          );
          const snapAfter = await byName("browser_snapshot").run({}, {});
          assert(snapAfter.output.includes("clicked-ok"), "5e: normal button click actually fired onclick handler");
        }
      } finally {
        shutdownBrowser();
        server.close();
        if (!prevKey) delete process.env.CANAGENT_INSTALL_KEY;
      }
    }
  } finally {
    setWorkspace(prevCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nrca-books-library-fixes.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
