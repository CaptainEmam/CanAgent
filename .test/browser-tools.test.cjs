/* NATIVE BROWSER PLUGIN — LIVE test against a real Edge (headless):
 * navigate a LOCAL page → snapshot with [ref]s → click the button ref →
 * re-snapshot proves the click landed → type into the input (oninput feeds
 * the status line) → screenshot PNG on disk → tabs list. Zero npm. */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { makeBrowserTools, shutdownBrowser } = require("../dist/plugins/browser/tools.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const PAGE = `<!doctype html><html><head><title>CanAgent Test Page</title></head><body style="margin:0">
<h1>Test Page</h1>
<p id="status">count: 0</p>
<button id="btn" style="position:fixed;left:100px;top:100px;width:120px;height:36px" onclick="window.n=(window.n||0)+1;document.getElementById('status').textContent='count: '+window.n">Click me</button>
<input id="inp" style="position:fixed;left:100px;top:150px;width:160px;height:28px" oninput="document.getElementById('status').textContent='typed:'+this.value" placeholder="type here"/>
<a href="#section2">jump link</a>
</body></html>`;

(async () => {
  const BROKEN_PAGE = `<!doctype html><html><head><title>Broken DOM Page</title></head><body>
<h1>Broken Shop</h1>
<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" style="display:none" alt="hidden1"/>
<script>nonExistentInitFn();</script>
</body></html>`;

  // local test server
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(req.url === "/broken" ? BROKEN_PAGE : PAGE);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/`;

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-browser-"));
  // Isolate Chromium profile per test run so concurrent/sequential suites never
  // collide on Windows DevToolsActivePort or SingletonLock files.
  if (!process.env.CANAGENT_INSTALL_KEY) {
    process.env.CANAGENT_INSTALL_KEY = path.join(ws, ".install-data", "install.key");
  }
  // engine/cdpEndpoint added by the browser upgrade (2026-11-04) — the test
  // exercises the stealth launch path headlessly
  const tools = makeBrowserTools({ headless: () => true, workspace: () => ws, engine: () => "stealth", cdpEndpoint: () => "http://localhost:9222" });
  const byName = (n) => tools.find((t) => t.spec.name === n);
  const ctx = {};

  try {
    // (a) navigate
    const nav = await byName("browser_navigate").run({ url }, ctx);
    assert(nav.output.includes("CanAgent Test Page"), `navigate loads the local page (got: ${nav.output.slice(0, 90)})`);

    // (b) snapshot with refs
    const snap1 = await byName("browser_snapshot").run({}, ctx);
    assert(/page: CanAgent Test Page/.test(snap1.output), "snapshot carries the page header");
    assert(/\[\d+\] button "Click me"/.test(snap1.output), "snapshot marks the button with a [ref]");
    const btnRef = parseInt(/\[(\d+)\] button "Click me"/.exec(snap1.output)[1], 10);
    const inputLine = /\[(\d+)\] input/.exec(snap1.output);

    // (c) click the button ref — the real effect must show on re-snapshot
    const clicked = await byName("browser_click").run({ ref: btnRef }, ctx);
    assert(clicked.output.startsWith("clicked"), `click accepted (got: ${clicked.output.slice(0, 80)})`);
    const snap2 = await byName("browser_snapshot").run({}, ctx);
    assert(snap2.output.includes("count: 1"), "re-snapshot proves the click REALLY executed (count: 1)");

    // (d) stale ref rejected honestly
    const stale = await byName("browser_click").run({ ref: 999 }, ctx);
    assert(stale.output.startsWith("ERROR") && stale.output.includes("snapshot"), "stale/unknown ref → honest error hinting a fresh snapshot");

    // (e) type into the input via its ref — oninput proves real key events
    if (inputLine) {
      const inpRef = parseInt(inputLine[1], 10);
      await byName("browser_type").run({ ref: inpRef, text: "hello" }, ctx);
      const snap3 = await byName("browser_snapshot").run({}, ctx);
      assert(snap3.output.includes("typed:hello"), `typing lands (got status line in snapshot)`);
    } else {
      assert(false, "input element not found in snapshot");
    }

    // (f) screenshot → real PNG file with dimensions
    const shot = await byName("browser_screenshot").run({}, ctx);
    const m = /saved: (.+) \((\d+)x(\d+)px/.exec(shot.output);
    assert(!!m, `screenshot reports path+dimensions (got: ${shot.output.slice(0, 100)})`);
    if (m) {
      const buf = fs.readFileSync(m[1]);
      assert(buf.slice(1, 4).toString() === "PNG", "screenshot file is a real PNG");
      assert(parseInt(m[2], 10) > 100 && parseInt(m[3], 10) > 100, `screenshot dimensions sane (${m[2]}x${m[3]})`);
    }

    // (g) tabs
    const tabs = await byName("browser_tabs").run({ action: "list" }, ctx);
    assert(tabs.output.includes(url), "tabs list shows the open tab");
    const nt = await byName("browser_tabs").run({ action: "new", url: "about:blank" }, ctx);
    assert(nt.output.includes("about:blank"), "new tab opens");
    const tabs2 = await byName("browser_tabs").run({ action: "list" }, ctx);
    assert(tabs2.output.split("\n").length >= 2, "two tabs listed");

    // (h) scroll — wheel OR js fallback must land (page height grows via JS)
    const sc = await byName("browser_scroll").run({ direction: "down", amount: 3 }, ctx);
    assert(/scrolled down 3 notches \((wheel|js fallback)\)/.test(sc.output), `scroll works with a guaranteed path (got: ${sc.output.slice(0, 80)})`);

    // (i) screencast — the side-panel stream delivers JPEG frames
    {
      const { attachPanelStream } = require("../dist/plugins/browser/tools.js");
      let frames = 0;
      const stop = await attachPanelStream(() => { frames++; }, () => {});
      await new Promise((r) => setTimeout(r, 3000));
      stop();
      assert(frames >= 1, `screencast delivered ${frames} frame(s) for the side panel`);
    }

    // (j) CLICK MENU appended to the snapshot (link refs survive truncation)
    await byName("browser_navigate").run({ url }, ctx);
    const snap4 = await byName("browser_snapshot").run({}, ctx);
    assert(snap4.output.includes("— CLICK MENU:"), "snapshot appends the CLICK MENU of link refs");
    assert(/→ #section2|#section2/.test(snap4.output), "CLICK MENU carries the link href");

    // (k) SELF-HEAL: close EVERY tab, then navigate → a tab is created
    const lst = await byName("browser_tabs").run({ action: "list" }, ctx);
    const idxs = [...lst.output.matchAll(/\[(\d+)\]/g)].map((m) => parseInt(m[1], 10)).sort((a, b) => b - a);
    for (const i of idxs) await byName("browser_tabs").run({ action: "close", index: i }, ctx);
    const nav2 = await byName("browser_navigate").run({ url }, ctx);
    assert(nav2.output.includes("CanAgent Test Page"), `zero tabs → navigate SELF-HEALS by opening one (got: ${nav2.output.slice(0, 80)})`);

    // (l) unresolvable host → ONE silent retry then the honest DNS error
    let dnsErr = "";
    try { await byName("browser_navigate").run({ url: "http://definitely-not-a-host-xyz.invalid/" }, ctx); } catch (e) { dnsErr = String(e.message ?? e); }
    assert(dnsErr.includes("ERR_NAME_NOT_RESOLVED"), `unresolvable host → honest DNS error (got: ${dnsErr.slice(0, 90)})`);

    // (m) INTERACTIVE SIDE PANEL — panel input arrives as REAL page events:
    // type via the panel into the fixed input, then click the fixed button —
    // both at known page coordinates (the user's embedded-browser contract)
    {
      const { browserPanelNavigate, browserPanelInput } = require("../dist/plugins/browser/tools.js");
      await browserPanelNavigate(url);
      await browserPanelInput("click", { x: 180, y: 164 }); // the fixed input's center
      await browserPanelInput("type", { text: "abc" });
      const s1 = await byName("browser_snapshot").run({}, ctx);
      assert(s1.output.includes("typed:abc"), `panel typing lands as real events (got: ${s1.output.split("\n").find((l) => l.includes("typed")) || "no status"})`);
      await browserPanelInput("click", { x: 160, y: 118 }); // the fixed button's center
      const s2 = await byName("browser_snapshot").run({}, ctx);
      assert(s2.output.includes("count: 1"), `panel click REALLY lands (got: ${s2.output.split("\n").find((l) => l.includes("count")) || "no status"})`);
    }

    // (n) LIVE DOM HEALTH: clean page reports OK; broken page catches real JS exception + hidden <img>
    {
      await byName("browser_navigate").run({ url }, ctx);
      const cleanSnap = await byName("browser_snapshot").run({}, ctx);
      assert(
        cleanSnap.output.includes("[DOM HEALTH] OK") && cleanSnap.meta && cleanSnap.meta.domHealthOk === true,
        `live DOM HEALTH OK on clean page (got: ${cleanSnap.meta && cleanSnap.meta.outputPreview})`,
      );
      await byName("browser_navigate").run({ url: url + "broken" }, ctx);
      const brokenSnap = await byName("browser_snapshot").run({}, ctx);
      assert(
        brokenSnap.output.includes("[DOM HEALTH] ISSUES DETECTED:") &&
          brokenSnap.output.includes("nonExistentInitFn") &&
          brokenSnap.output.includes("hidden or zero-sized") &&
          brokenSnap.meta &&
          brokenSnap.meta.domHealthOk === false,
        `live DOM HEALTH catches uncaught JS ReferenceError + all-hidden <img> (got: ${brokenSnap.meta && brokenSnap.meta.outputPreview})`,
      );
    }

    // (h) plan-mode mutating names exist for the agent gate (static contract)
    assert(tools.some((t) => t.spec.needsPermission === "browser"), "mutating browser tools gate through the browser permission");
  } finally {
    shutdownBrowser();
    server.close();
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ }
  }

  console.log(`\nbrowser-tools.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); shutdownBrowser(); process.exit(1); });
