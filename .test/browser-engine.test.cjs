/* BROWSER UPGRADE (2026-11-04 request): Playwright-Chromium stealth engine +
 * CDP connect mode for login sessions. Unit checks + ONE live stealth launch
 * driving a real page (navigate → webdriver flag → snapshot → screenshot). */
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const cdp = require("../dist/plugins/browser/cdp.js");
const { CdpBrowser, findBrowserExe, findPlaywrightChromium, STEALTH_LAUNCH_ARGS, STEALTH_INIT_SCRIPT, PANEL_VIEWPORT } = cdp;

/* ── unit: resolution + stealth constants ── */
const pw = findPlaywrightChromium();
assert(pw !== null && fs.existsSync(pw), `playwright chromium resolved: ${pw}`);
assert(findBrowserExe() === pw, "findBrowserExe prefers the playwright chromium build");
assert(STEALTH_LAUNCH_ARGS.some((a) => a.includes("AutomationControlled")), "launch args kill navigator.webdriver at source");
assert(/webdriver/.test(STEALTH_INIT_SCRIPT) && /plugins/.test(STEALTH_INIT_SCRIPT) && /languages/.test(STEALTH_INIT_SCRIPT), "init script covers webdriver/plugins/languages");
assert(PANEL_VIEWPORT.w === 1440 && PANEL_VIEWPORT.h === 900, "single PINNED viewport 1440x900 (no randomization, no device cycling)");

/* ── unit: connect mode to a dead endpoint → honest, actionable error ── */
(async () => {
  let honest = "";
  try {
    await CdpBrowser.connectOverHttp("http://localhost:9222");
  } catch (e) {
    honest = String(e.message || e);
  }
  assert(/remote-debugging-port=9222/.test(honest), `connect-mode failure tells the user exactly how to start Chrome (${honest.slice(0, 60)}…)`);

  /* ── LIVE: stealth launch (headless) → drive a real page ── */
  if (!pw) {
    console.log(`\nBROWSER TESTS: ${pass} PASS / ${fail} FAIL (live part skipped — no chromium)`);
    process.exit(fail ? 1 : 0);
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-browser-"));
  try {
    const b = await CdpBrowser.launch({ headless: true, profileDir: profile });
    const { sessionId } = await b.ensurePageSession();
    await b.navigate(sessionId, "https://example.com/");
    const wd = await b.eval(sessionId, "navigator.webdriver");
    assert(wd === false || wd === undefined || wd === null, `navigator.webdriver is falsy over CDP (got ${JSON.stringify(wd)})`);
    const plug = await b.eval(sessionId, "navigator.plugins.length");
    assert(Number(plug) > 0, `navigator.plugins is populated (got ${plug})`);
    const lang = await b.eval(sessionId, "Array.isArray(navigator.languages) && navigator.languages.length > 0");
    assert(lang === true, "navigator.languages is an array (init script)");
    const title = await b.navigate(sessionId, "https://example.com/");
    assert(/example/i.test(title.title || ""), `navigate returns the page title (${title.title})`);
    const img = await b.screenshot(sessionId, false);
    assert(typeof img.base64 === "string" && img.base64.length > 1000, `screenshot captured (${(img.base64.length / 1024) | 0} KB base64)`);
    b.kill(); // owned launch → close is correct
  } catch (e) {
    fail++;
    console.log("FAIL  live stealth drive:", e.message || e);
  }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked profile files on win */ }

  console.log(`\nBROWSER TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
