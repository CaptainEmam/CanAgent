/* F4 regression (production hardening 2026-11-12): launch-safety for OS
 * handoff. Two pure predicates against dist/util/launch-safety.js:
 *
 * - isSafeExternalUrl: shell.openExternal used to receive ANY non-self URL
 *   (file:, ms-msdt:, search-ms:, custom schemes) — a prompt-injection →
 *   OS-launch primitive the moment the UI renders a markdown link.
 * - isSafeOpenTarget: the Files-panel "open" ran `cmd start` on ANY
 *   workspace file — a prompt-injected model plants evil.bat/.url/.lnk and
 *   waits for one user click (fs/act bypasses the approval flow entirely).
 * Pure module — no Electron, no server boot. */
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { isSafeExternalUrl, isSafeOpenTarget } = require("../dist/util/launch-safety.js");

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── isSafeExternalUrl: web only ── */
check(isSafeExternalUrl("https://github.com/x/y") === true, "url: https passes");
check(isSafeExternalUrl("http://example.com") === true, "url: http passes");
check(isSafeExternalUrl("HTTPS://EXAMPLE.COM/A?b=1#f") === true, "url: case-insensitive scheme + query/hash pass");
check(isSafeExternalUrl("file:///C:/Users/x/secret.txt") === false, "url: file: refused");
check(isSafeExternalUrl("ms-msdt:defender") === false, "url: ms-msdt: refused (OS diag launcher)");
check(isSafeExternalUrl("search-ms:query=hack") === false, "url: search-ms: refused");
check(isSafeExternalUrl("javascript:alert(document.domain)") === false, "url: javascript: refused");
check(isSafeExternalUrl("vbscript:msgbox") === false, "url: vbscript: refused");
check(isSafeExternalUrl("myapp://deep/link") === false, "url: custom protocol handlers refused");
check(isSafeExternalUrl("ftp://files.example.com") === false, "url: ftp refused");
check(isSafeExternalUrl("data:text/html,<script>1</script>") === false, "url: data: refused");
check(isSafeExternalUrl("") === false, "url: empty refused");
check(isSafeExternalUrl("   ") === false, "url: whitespace-only refused");
check(isSafeExternalUrl("not a url at all") === false, "url: garbage refused");
check(isSafeExternalUrl(undefined) === false, "url: undefined refused (fail-closed)");

/* ── isSafeOpenTarget: strict document/image/data allowlist ── */
// allowed — real documents, images, data
for (const f of ["README.md", "notes.txt", "data.csv", "report.pdf", "chart.png", "photo.JPG", "doc.docx", "sheet.xlsx", "deck.pptx", "conf.yaml", "run.log", "pkg.json"]) {
  check(isSafeOpenTarget(f) === true, `open: ${f} allowed`);
}
// refused — the actual attack: model-writable executables and shortcuts
for (const f of ["evil.bat", "evil.cmd", "evil.ps1", "evil.vbs", "evil.hta", "evil.exe", "evil.com", "evil.scr", "evil.msi", "evil.sh", "evil.js", "evil.jar", "shortcut.url", "shortcut.lnk", "macro.docm", "macro.xlsm", "macro.pptm", "legacy.doc", "legacy.xls", "page.html", "page.svg", "page.xml", "hook.py", "noext", ".bat"]) {
  check(isSafeOpenTarget(f) === false, `open: ${f} REFUSED`);
}
check(isSafeOpenTarget("") === false, "open: empty refused");
check(isSafeOpenTarget(undefined) === false, "open: undefined refused (fail-closed)");
// case + path forms: the extension decides, wherever the file lives
check(isSafeOpenTarget("C:\\tmp\\x\\EVIL.BaT") === false, "open: case-insensitive refusal through a path");
check(isSafeOpenTarget("docs/readme.md") === true, "open: relative path with safe extension allowed");

console.log(fails === 0 ? "\nlaunch-safety: ALL PASS" : `\nlaunch-safety: ${fails} FAILING`);
process.exitCode = fails === 0 ? 0 : 1;
