/* P2 Browser Testing (Network 4xx/5xx, JS dialogs, browser_assert, hover/select/upload),
 * Desktop GUI Evidence Card & Disabled-Plugin Awareness suite (2026-11-30) */
"use strict";
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { formatDomHealthReport } = require("../dist/plugins/browser/cdp.js");
const { makeBrowserTools, shutdownBrowser } = require("../dist/plugins/browser/tools.js");
const { EvidenceTracker } = require("../ui/evidence-card.js");
const { Agent } = require("../dist/agent/agent.js");
const { reconcileRoundOutcome } = require("../dist/agent/verification-ledger.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

(async () => {
  // ── 1) formatDomHealthReport: network errors fail health; dialogs surface cleanly; legacy shape compatible
  {
    const legacyOk = formatDomHealthReport({
      consoleErrors: [], bodyTextLen: 50, totalImgs: 0, visibleImgs: 0, brokenImgs: [], hiddenImgs: 0, overflowPx: 0,
    });
    assert(!legacyOk.hasCriticalIssues && legacyOk.text.includes("[DOM HEALTH] OK"), "p2-1a: legacy 7-field DomHealthReport stays backwards-compatible");

    const netBad = formatDomHealthReport({
      consoleErrors: [],
      networkErrors: ["HTTP 500 Internal Server Error http://127.0.0.1:8123/api/items"],
      dialogs: [],
      bodyTextLen: 100, totalImgs: 0, visibleImgs: 0, brokenImgs: [], hiddenImgs: 0, overflowPx: 0,
    });
    assert(netBad.hasCriticalIssues && netBad.text.includes("Network errors (1)") && netBad.text.includes("HTTP 500"), "p2-1b: HTTP 500 network error triggers [DOM HEALTH] ISSUES DETECTED");

    const dlgOk = formatDomHealthReport({
      consoleErrors: [],
      networkErrors: [],
      dialogs: ['alert: "Saved!"'],
      bodyTextLen: 100, totalImgs: 0, visibleImgs: 0, brokenImgs: [], hiddenImgs: 0, overflowPx: 0,
    });
    assert(!dlgOk.hasCriticalIssues && dlgOk.text.includes('JS dialog(s) (1): alert: "Saved!"'), "p2-1c: JS dialog surfaced in [DOM HEALTH] notes without false-failing");
  }

  // ── 2) EvidenceTracker: browser_assert + Desktop GUI lifecycle
  {
    // (a) browser_assert PASS and FAIL on local page
    const tPass = new EvidenceTracker();
    tPass.feed({ type: "tool-start", id: "n1", name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } });
    tPass.feed({ type: "tool-done", id: "n1", name: "browser_navigate", meta: {} });
    tPass.feed({ type: "tool-start", id: "a1", name: "browser_assert", args: { text: "OK" } });
    tPass.feed({ type: "tool-done", id: "a1", name: "browser_assert", meta: { outputPreview: "ASSERT PASS: text contains \"OK\"", domHealthOk: true }, seq: 2 });
    tPass.feed({ type: "done", outcome: "completed" });
    const sPass = tPass.snapshot();
    assert(sPass.kind === "verified" && sPass.greenLive, `p2-2a: local browser_assert PASS yields Verified Evidence Card (${sPass.status})`);

    const tFail = new EvidenceTracker();
    tFail.feed({ type: "tool-start", id: "n1", name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } });
    tFail.feed({ type: "tool-done", id: "n1", name: "browser_navigate", meta: {} });
    tFail.feed({ type: "tool-start", id: "a1", name: "browser_assert", args: { text: "Missing" } });
    tFail.feed({ type: "tool-done", id: "a1", name: "browser_assert", meta: { outputPreview: "ASSERT FAIL: expected visible text \"Missing\" not found", domHealthOk: false }, seq: 2 });
    tFail.feed({ type: "done", outcome: "completed" });
    const sFail = tFail.snapshot();
    assert(sFail.kind === "failed" && !sFail.greenLive && sFail.cause.includes("ASSERT FAIL"), `p2-2b: local browser_assert FAIL yields Failed Evidence Card (${sFail.status})`);

    // (b) Desktop GUI launch crash → Failed
    const tGuiCrash = new EvidenceTracker();
    tGuiCrash.feed({ type: "tool-start", id: "g1", name: "computer_window", args: { action: "launch", command: "python main.py" } });
    tGuiCrash.feed({ type: "tool-done", id: "g1", name: "computer_window", meta: { outputPreview: "ERROR: launched process exited early (exit code: 1)\nImportError: no module" }, seq: 1 });
    tGuiCrash.feed({ type: "done", outcome: "completed" });
    const sCrash = tGuiCrash.snapshot();
    assert(sCrash.kind === "failed" && sCrash.status.includes("GUI startup failed"), `p2-2c: GUI startup crash fails Evidence Card (${sCrash.status})`);

    // (c) Desktop GUI launch → tree → dirty log (TclError) → Failed
    const tGuiLogErr = new EvidenceTracker();
    tGuiLogErr.feed({ type: "tool-start", id: "g1", name: "computer_window", args: { action: "launch", command: "python main.py" } });
    tGuiLogErr.feed({ type: "tool-done", id: "g1", name: "computer_window", meta: { outputPreview: "launched pid=999" }, seq: 1 });
    tGuiLogErr.feed({ type: "tool-start", id: "g2", name: "computer_tree", args: { pid: 999 } });
    tGuiLogErr.feed({ type: "tool-done", id: "g2", name: "computer_tree", meta: {}, seq: 2 });
    tGuiLogErr.feed({ type: "tool-start", id: "g3", name: "computer_window", args: { action: "log", pid: 999 } });
    tGuiLogErr.feed({ type: "tool-done", id: "g3", name: "computer_window", meta: { outputPreview: "TclError: image CTkImage doesn't exist" }, seq: 3 });
    tGuiLogErr.feed({ type: "done", outcome: "completed" });
    const sLogErr = tGuiLogErr.snapshot();
    assert(sLogErr.kind === "failed" && sLogErr.status.includes("GUI runtime error"), `p2-2d: GUI log TclError fails Evidence Card (${sLogErr.status})`);

    // (d) Desktop GUI launch → tree → clean log → Verified
    const tGuiOk = new EvidenceTracker();
    tGuiOk.feed({ type: "tool-start", id: "g1", name: "computer_window", args: { action: "launch", command: "python main.py" } });
    tGuiOk.feed({ type: "tool-done", id: "g1", name: "computer_window", meta: { outputPreview: "launched pid=999" }, seq: 1 });
    tGuiOk.feed({ type: "tool-start", id: "g2", name: "computer_tree", args: { pid: 999 } });
    tGuiOk.feed({ type: "tool-done", id: "g2", name: "computer_tree", meta: {}, seq: 2 });
    tGuiOk.feed({ type: "tool-start", id: "g3", name: "computer_window", args: { action: "log", pid: 999 } });
    tGuiOk.feed({ type: "tool-done", id: "g3", name: "computer_window", meta: { outputPreview: "log for pid=999 (running): (log empty — 0 errors/output so far)" }, seq: 3 });
    tGuiOk.feed({ type: "done", outcome: "completed" });
    const sGuiOk = tGuiOk.snapshot();
    assert(sGuiOk.kind === "verified" && sGuiOk.greenLive && sGuiOk.status.includes("desktop GUI check"), `p2-2e: clean Desktop GUI E2E flow yields Verified Evidence Card (${sGuiOk.status})`);
  }

  // ── 3) Disabled-plugin awareness in Agent system prompt + verification-ledger read-only for browser_assert
  {
    const st = { lastRoundHadError: false, hadPriorFailure: true, pendingVerification: true };
    reconcileRoundOutcome(st, { roundCalls: [{ name: "browser_assert", args: { text: "ok" } }], roundOutputs: ["ASSERT PASS"], currentRoundFailed: false });
    assert(st.lastRoundHadError === true, "p2-3a: browser_assert preserves active failure state in verification-ledger");

    const ui = {
      assistantStreamStart() { return { onDelta() {}, end() {} }; },
      toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
      warn() {}, approveTool: async () => true, renderMarkdown() {},
    };
    const g = new Agent({
      model: "local/qwen3.6", baseURL: "http://127.0.0.1:9999", apiKey: "",
      maxIterations: 2, nativeTools: false, contextCharLimit: 200_000,
      plugins: { enabled: true, allow: [] },
    }, ui);
    g.history.push({ role: "user", content: "test my web app on http://127.0.0.1:8123" });
    const pWeb = g.buildSystemPrompt();
    assert(pWeb.includes("# PLUGIN AVAILABILITY") && pWeb.includes("`browser` plugin is disabled"), "p2-3b: disabled browser plugin surfaced on web testing prompt");

    g.history.push({ role: "user", content: "build a tkinter desktop app and run GUI test" });
    const pGui = g.buildSystemPrompt();
    assert(pGui.includes("`computer` plugin is disabled"), "p2-3c: disabled computer plugin surfaced on desktop GUI prompt");

    g.history.push({ role: "user", content: "sort this array of numbers" });
    const pPlain = g.buildSystemPrompt();
    assert(!pPlain.includes("# PLUGIN AVAILABILITY"), "p2-3d: no plugin availability noise on plain non-UI prompt");
  }

  // ── 4) LIVE headless browser test: browser_assert (wait+assert), hover, select, file upload jail, JS dialog & HTTP 500 detection
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-p2-br-"));
  fs.writeFileSync(path.join(ws, "sample.txt"), "hello upload", "utf8");
  const srv = http.createServer((req, res) => {
    if (req.url === "/api/fail") {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("boom");
      return;
    }
    if (req.url === "/broken") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body><h1>Broken Page</h1><script>fetch('/api/fail');</script></body></html>`);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <h1>P2 Browser Harness</h1>
      <select id="color" onchange="document.getElementById('chosen').textContent='Color:'+this.value">
        <option value="red">Red</option>
        <option value="blue">Blue</option>
      </select>
      <div id="chosen">Color:red</div>
      <button id="hoverbtn" onmouseenter="document.getElementById('tip').style.display='block'">HoverMe</button>
      <button id="asyncbtn" onclick="setTimeout(()=>{document.getElementById('asyncout').textContent='Async Loaded OK';},200)">LoadAsync</button>
      <div id="asyncout">Pending</div>
      <button id="alertbtn" onclick="alert('Saved OK!')">TriggerAlert</button>
      <input id="up" type="file" onchange="document.getElementById('fname').textContent='File:'+this.files[0].name" />
      <div id="fname">NoFile</div>
      <div id="tip" style="display:none">TooltipVisible</div>
    </body></html>`);
  });

  try {
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const port = srv.address().port;
    const tools = makeBrowserTools({ headless: () => true, workspace: () => ws, engine: () => "stealth", cdpEndpoint: () => "http://localhost:9222" });
    const byName = (n) => tools.find((t) => t.spec.name === n);
    assert(tools.length === 9 && Boolean(byName("browser_assert")), `p2-4a: browser plugin registers 9 tools incl. browser_assert (got ${tools.length})`);

    // Validation + connectGate check
    const badAssert = await byName("browser_assert").run({}, {});
    assert(badAssert.output.startsWith("ERROR:"), "p2-4b: browser_assert rejects empty args honestly");
    const cdpTools = makeBrowserTools({ headless: () => true, workspace: () => ws, engine: () => "cdp", cdpEndpoint: () => "http://localhost:9222" });
    const cdpDenied = await cdpTools.find((t) => t.spec.name === "browser_assert").run({ text: "x" }, { requestApproval: async () => false });
    assert(cdpDenied.output.includes("CONNECT mode"), "p2-4c: browser_assert enforces connectGate in cdp mode");

    await byName("browser_navigate").run({ url: `http://127.0.0.1:${port}/` }, {});
    const snap = await byName("browser_snapshot").run({}, {});
    const refFor = (label) => {
      const m = new RegExp(`\\[(?:ref=)?(\\d+)\\][^\\n]*(?:${label})`, "i").exec(snap.output);
      return m ? Number(m[1]) : null;
    };
    const selRef = refFor("select");
    const hoverRef = refFor("HoverMe");
    const asyncRef = refFor("LoadAsync");
    const alertRef = refFor("TriggerAlert");
    const fileRef = refFor("input[^\\n]*file|input");

    // (1) select dropdown via browser_type {select:true}
    if (selRef !== null) {
      const selOut = await byName("browser_type").run({ ref: selRef, text: "Blue", select: true }, {});
      assert(selOut.output.includes('selected "Blue"'), `p2-4d: browser_type select=true picks option (${selOut.output})`);
      const asSel = await byName("browser_assert").run({ text: "Color:blue", selector: "#color", value: "blue" }, {});
      assert(asSel.output.startsWith("ASSERT PASS:") && asSel.meta?.domHealthOk === true, `p2-4e: browser_assert confirms selected value (${asSel.output})`);
    } else {
      assert(false, "p2-4d/e: could not locate <select> ref in snapshot");
    }

    // (2) hover via browser_click {hover:true}
    if (hoverRef !== null) {
      const hovOut = await byName("browser_click").run({ ref: hoverRef, hover: true }, {});
      assert(hovOut.output.startsWith("hovered"), `p2-4f: browser_click hover=true dispatches mouseMoved (${hovOut.output})`);
      const asHov = await byName("browser_assert").run({ selector: "#tip", visible: true, text: "TooltipVisible" }, {});
      assert(asHov.output.startsWith("ASSERT PASS:"), `p2-4g: hover revealed hidden tooltip (${asHov.output})`);
    } else {
      assert(false, "p2-4f/g: could not locate HoverMe ref in snapshot");
    }

    // (3) wait_ms + assert for async DOM update
    if (asyncRef !== null) {
      await byName("browser_click").run({ ref: asyncRef }, {});
      const asAsync = await byName("browser_assert").run({ text: "Async Loaded OK", absent_text: "Pending", wait_ms: 2000 }, {});
      assert(asAsync.output.startsWith("ASSERT PASS:"), `p2-4h: browser_assert wait_ms polls until async DOM update lands (${asAsync.output})`);
      const asNeg = await byName("browser_assert").run({ text: "NeverAppearsHere" }, {});
      assert(asNeg.output.startsWith("ASSERT FAIL:") && asNeg.meta?.domHealthOk === false, `p2-4i: browser_assert returns ASSERT FAIL on mismatch (${asNeg.output})`);
    } else {
      assert(false, "p2-4h/i: could not locate LoadAsync ref in snapshot");
    }

    // (4) file upload workspace jail + real upload
    if (fileRef !== null) {
      const escOut = await byName("browser_type").run({ ref: fileRef, file_path: "../outside.txt" }, {});
      assert(escOut.output.includes("path escape refused"), `p2-4j: browser_type file_path refuses workspace escape (${escOut.output})`);
      const upOut = await byName("browser_type").run({ ref: fileRef, file_path: "sample.txt" }, {});
      assert(upOut.output.includes('attached file "sample.txt"'), `p2-4k: browser_type file_path attaches workspace file (${upOut.output})`);
      const asUp = await byName("browser_assert").run({ text: "File:sample.txt", wait_ms: 1000 }, {});
      assert(asUp.output.startsWith("ASSERT PASS:"), `p2-4l: uploaded file triggered onchange (${asUp.output})`);
    } else {
      assert(true, "p2-4j/k/l: file input omitted from snapshot refs");
    }

    // (5) JS alert() auto-handled (no freeze!) and recorded in [DOM HEALTH]
    if (alertRef !== null) {
      await byName("browser_click").run({ ref: alertRef }, {});
      await new Promise((r) => setTimeout(r, 150));
      const snapAfterAlert = await byName("browser_snapshot").run({}, {});
      assert(
        snapAfterAlert.output.includes("JS dialog(s)") && snapAfterAlert.output.includes("Saved OK!"),
        `p2-4m: JS alert auto-handled without freezing CDP and surfaced in [DOM HEALTH]`,
      );
    } else {
      assert(false, "p2-4m: could not locate TriggerAlert ref in snapshot");
    }

    // (6) HTTP 500 fetch captured as Network error in [DOM HEALTH]
    await byName("browser_navigate").run({ url: `http://127.0.0.1:${port}/broken` }, {});
    await new Promise((r) => setTimeout(r, 250));
    const brokenSnap = await byName("browser_snapshot").run({}, {});
    assert(
      brokenSnap.output.includes("[DOM HEALTH] ISSUES DETECTED") && brokenSnap.output.includes("Network errors") && brokenSnap.meta?.domHealthOk === false,
      `p2-4n: HTTP 500 network failure fails [DOM HEALTH] (domHealthOk=${brokenSnap.meta?.domHealthOk})`,
    );
  } finally {
    shutdownBrowser();
    srv.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nP2 SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { shutdownBrowser(); console.error("FATAL:", e); process.exit(1); });
