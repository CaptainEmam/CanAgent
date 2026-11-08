/* LIVE stealth fingerprint battery — drives the real stealth Chromium to a
 * bot-checked site (bing.com) and inspects the classic automation tells. */
const { CdpBrowser } = require("../dist/plugins/browser/cdp.js");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-fp-"));
  const b = await CdpBrowser.launch({ headless: true, profileDir: profile });
  const { sessionId } = await b.ensurePageSession();
  await b.navigate(sessionId, "https://www.bing.com/", 25000);
  const expr = 'JSON.stringify({webdriver: navigator.webdriver, ua_headless: /HeadlessChrome/i.test(navigator.userAgent), ua: navigator.userAgent.slice(0, 55), chrome_runtime: typeof window.chrome !== "undefined" && !!window.chrome.runtime, plugins: navigator.plugins.length, languages_is_array: Array.isArray(navigator.languages), hardwareConcurrency: navigator.hardwareConcurrency, notification_perm: (window.Notification ? Notification.permission : "none"), window_size: window.innerWidth + "x" + window.innerHeight})';
  const raw = await b.eval(sessionId, expr);
  console.log("FINGERPRINT:", raw);
  const fp = JSON.parse(raw);
  let pass = 0, fail = 0;
  const check = (cond, label) => { if (cond) { pass++; console.log("PASS  " + label); } else { fail++; console.log("FAIL  " + label); } };
  check(fp.webdriver === false || fp.webdriver === undefined || fp.webdriver === null, `navigator.webdriver falsy (got ${JSON.stringify(fp.webdriver)})`);
  check(fp.ua_headless === false, "UA carries no HeadlessChrome marker");
  check(fp.chrome_runtime === true, "window.chrome.runtime present");
  check(fp.plugins > 0, `navigator.plugins populated (${fp.plugins})`);
  check(fp.languages_is_array === true, "navigator.languages is an array");
  check(fp.hardwareConcurrency >= 2, `real hardwareConcurrency (${fp.hardwareConcurrency})`);
  check(/1[3-9]\d{2}x[789]\d{2}/.test(fp.window_size), `human desktop-class window (${fp.window_size})`);
  b.kill();
  console.log(`\nFINGERPRINT BATTERY: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FP ERROR:", e.message || e); process.exit(1); });
