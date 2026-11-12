/* F12 regression (production hardening 2026-11-12): browser hygiene.
 *   - navigation: http(s)/about ONLY — file:/data: rendered local/inline
 *     content the snapshot then reads into model context (a local-file read
 *     path bypassing the workspace jail); every other scheme refused
 *   - profile: the stealth profile (the managed browser's COOKIES) lives in
 *     the per-install data dir, NEVER in the workspace; a legacy in-workspace
 *     profile migrates once
 * Pure modules + fs — key path redirected via CANAGENT_INSTALL_KEY. */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-browser-hygiene-"));
process.env.CANAGENT_INSTALL_KEY = path.join(TMP, "install.key");

const { isNavigableUrl } = require("../dist/plugins/browser/cdp.js");
const { browserProfileDir } = require("../dist/plugins/browser/tools.js");

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── navigation scheme policy ── */
check(isNavigableUrl("https://example.com/x?q=1") === true, "nav: https passes");
check(isNavigableUrl("http://localhost:8123/health") === true, "nav: http passes");
check(isNavigableUrl("about:blank") === true, "nav: about: passes");
check(isNavigableUrl("file:///C:/Users/x/secret.txt") === false, "nav: file: REFUSED (local-file read path)");
check(isNavigableUrl("data:text/html,<h1>x</h1>") === false, "nav: data: REFUSED (inline content into context)");
check(isNavigableUrl("javascript:document.title") === false, "nav: javascript: refused");
check(isNavigableUrl("ws://x") === false, "nav: ws: refused");
check(isNavigableUrl("chrome://settings") === false, "nav: chrome:// refused");
check(isNavigableUrl("") === false, "nav: empty refused");
check(isNavigableUrl(undefined) === false, "nav: undefined refused (fail-closed)");
check(isNavigableUrl("  https://spaces.com  ") === true, "nav: surrounding whitespace tolerated");

/* ── profile relocation out of the workspace ── */
{
  const ws = path.join(TMP, "ws1");
  fs.mkdirSync(path.join(ws, ".canagent", "browser-profile", "Default"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".canagent", "browser-profile", "Default", "Cookies"), "cookie-bytes", "utf8");
  const dir = browserProfileDir(ws);
  const expected = path.join(path.dirname(process.env.CANAGENT_INSTALL_KEY), "browser-profile");
  check(dir === expected, "profile: resolved under the per-install data dir (CANAGENT_INSTALL_KEY redirected)");
  check(!fs.existsSync(path.join(ws, ".canagent", "browser-profile")), "profile: the LEGACY in-workspace profile is GONE (migrated)");
  check(fs.readFileSync(path.join(dir, "Default", "Cookies"), "utf8") === "cookie-bytes", "profile: the migrated cookies are intact");
  const again = browserProfileDir(ws);
  check(again === dir && fs.existsSync(path.join(again, "Default", "Cookies")), "profile: idempotent (no re-migration churn)");
}
{
  process.env.CANAGENT_INSTALL_KEY = path.join(TMP, "fresh", "install.key"); // a pristine data dir for this scenario
  const ws = path.join(TMP, "ws2");
  fs.mkdirSync(ws, { recursive: true });
  const dir = browserProfileDir(ws);
  check(dir === path.join(TMP, "fresh", "browser-profile") && fs.existsSync(dir) === false, "profile: no legacy → path only, nothing created until launch");
}

console.log(fails === 0 ? "\nbrowser-hygiene: ALL PASS" : `\nbrowser-hygiene: ${fails} FAILING`);
process.exitCode = fails === 0 ? 0 : 1;
