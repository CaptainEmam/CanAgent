/* Evidence Card v2 contract & regression tests:
 *  - Pure chat ("مساء الخير") & clean read-only exploration → shouldShow=false
 *  - Web page verified via localhost curl HTTP 200 → Verified (green) + all new files shown
 *  - Localhost curl returning HTTP 500/404/000 (even with exit 0) → Failed (never green!)
 *  - node --check, npm run build, vite build, playwright test → recognized in both backend & UI
 *  - Local browser_navigate + browser_snapshot/screenshot → Verified; external URL → NOT verified
 *  - Arbitrary scripts (python _diag.py / echo 200) → still rejected as verification
 *  - Arabic word-boundary claim check ("متكامل" does NOT false-match "تم")
 *  - Abnormal outcomes (fatal / protocol-collapsed / unverified) → shouldShow=true */
const { EvidenceTracker } = require("../ui/evidence-card.js");
const ev = require("../dist/agent/evidence.js");

let pass = 0, fail = 0;
const assert = (c, m) => { if (c) { pass++; console.log("PASS  " + m); } else { fail++; console.log("FAIL  " + m); } };

// 1. Pure casual chat ("مساء الخير") → shouldShow=false
{
  const t = new EvidenceTracker();
  t.finalTextNote("مساء النور! كيف أقدر أساعدك في مشروعك اليوم؟");
  t.feed({ type: "done", outcome: "completed" });
  const s = t.snapshot();
  assert(s.shouldShow === false, "pure chat ('مساء الخير') hides Evidence Card (shouldShow=false)");
  assert(s.badge === null, "pure chat greeting has no Unverified badge");
}

// 2. Clean read-only exploration (walk + read, 0 mutations) → shouldShow=false
{
  const t = new EvidenceTracker();
  t.feed({ type: "tool-start", id: "r1", name: "walk", args: { depth: 3 } });
  t.feed({ type: "tool-done", id: "r1", seq: 2, meta: {} });
  t.feed({ type: "tool-start", id: "r2", name: "read", args: { path: "index.html" } });
  t.feed({ type: "tool-done", id: "r2", seq: 4, meta: {} });
  t.finalTextNote("المشروع يتكون من صفحة متكاملة.");
  t.feed({ type: "done", outcome: "completed" });
  const s = t.snapshot();
  assert(s.shouldShow === false, "read-only exploration hides Evidence Card");
  assert(s.badge === null, "word 'متكاملة' does NOT false-trigger 'تم' claim badge");
}

// 3. Web landing page created (new files meta.add + append=true) + curl localhost HTTP 200
{
  const t = new EvidenceTracker();
  t.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  t.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 150, del: 0 } });
  t.feed({ type: "tool-start", id: "w2", name: "write", args: { path: "index.html", append: true } });
  t.feed({ type: "tool-done", id: "w2", seq: 4, meta: { addedLines: 164, removedLines: 0 } });
  t.feed({ type: "tool-start", id: "w3", name: "write", args: { path: "styles.css" } });
  t.feed({ type: "tool-done", id: "w3", seq: 6, meta: { add: 286, del: 0 } });
  t.feed({ type: "tool-start", id: "w4", name: "write", args: { path: "app.js" } });
  t.feed({ type: "tool-done", id: "w4", seq: 8, meta: { add: 208, del: 0 } });
  t.feed({ type: "tool-start", id: "b1", name: "bash", args: { command: 'curl -s -o NUL -w "%{http_code}" http://127.0.0.1:8123' } });
  t.feed({ type: "tool-done", id: "b1", seq: 10, meta: { outputPreview: "stdout:\n200\nexit code: 0 (success)" } });
  t.finalTextNote("تم إنشاء صفحة الهبوط بنجاح — HTTP 200");
  t.feed({ type: "done", outcome: "completed" });
  const s = t.snapshot();
  assert(s.shouldShow === true, "web page task shows Evidence Card");
  assert(s.kind === "verified" && s.greenLive === true, "localhost curl HTTP 200 marks task Verified (green)");
  assert(s.status === "Verified: HTTP 200 · exit 0", "status reports exact HTTP 200 evidence");
  assert(s.badge === null, "no Unverified badge when HTTP 200 passed");
  assert(s.files.length === 3, "all 3 newly created files appear in Evidence Card");
  const idx = s.files.find((f) => f.path === "index.html");
  assert(idx && idx.added === 314 && idx.removed === 0, "append chunks accumulate cleanly (150 + 164 = 314)");
}

// 4. Localhost curl returning 500, 404, or 000 (even with exit 0!) → FAILED (never green)
for (const badCode of ["500", "404", "000"]) {
  const t = new EvidenceTracker();
  t.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  t.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 20, del: 0 } });
  t.feed({ type: "tool-start", id: "b1", name: "bash", args: { command: 'curl -s -o NUL -w "%{http_code}" http://127.0.0.1:8123' } });
  t.feed({ type: "tool-done", id: "b1", seq: 4, meta: { outputPreview: `stdout:\n${badCode}\nexit code: 0 (success)` } });
  t.feed({ type: "done", outcome: "completed" });
  const s = t.snapshot();
  assert(s.kind === "failed" && !s.greenLive, `curl HTTP ${badCode} (even with exit 0) is strictly FAILED`);
}

// 5. node --check & npm run build recognized in BOTH backend & UI
for (const cmd of ["node --check app.js", "npm run build", "vite build", "playwright test"]) {
  assert(ev.VERIFICATION_CMD_RE.test(cmd), `backend VERIFICATION_CMD_RE matches: ${cmd}`);
  const t = new EvidenceTracker();
  t.feed({ type: "tool-start", id: "b", name: "bash", args: { command: cmd } });
  t.feed({ type: "tool-done", id: "b", seq: 2, meta: { outputPreview: "exit code: 0 (success)" } });
  assert(t.snapshot().kind === "verified", `UI EvidenceTracker verifies: ${cmd}`);
}

// 6. Local browser verification works; external browsing does NOT verify workspace code
{
  const t = new EvidenceTracker();
  t.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  t.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 40, del: 0 } });
  t.feed({ type: "tool-start", id: "br1", name: "browser_navigate", args: { url: "http://127.0.0.1:8123" } });
  t.feed({ type: "tool-done", id: "br1", seq: 4, meta: {} });
  t.feed({ type: "tool-start", id: "br2", name: "browser_snapshot", args: {} });
  t.feed({ type: "tool-done", id: "br2", seq: 6, meta: {} });
  const s = t.snapshot();
  assert(s.kind === "verified" && s.status.includes("browser check"), "localhost browser_navigate + browser_snapshot counts as Verified");

  const tExt = new EvidenceTracker();
  tExt.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  tExt.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 40, del: 0 } });
  tExt.feed({ type: "tool-start", id: "br1", name: "browser_navigate", args: { url: "https://example.com" } });
  tExt.feed({ type: "tool-done", id: "br1", seq: 4, meta: {} });
  tExt.feed({ type: "tool-start", id: "br2", name: "browser_snapshot", args: {} });
  tExt.feed({ type: "tool-done", id: "br2", seq: 6, meta: {} });
  assert(tExt.snapshot().kind === "none", "external https://example.com browse does NOT falsely verify local code");
}

// 7. Arbitrary scripts still NOT verification
for (const nonVerify of ["python _diag.py", "echo 200", "curl https://example.com"]) {
  assert(!ev.VERIFICATION_CMD_RE.test(nonVerify), `backend rejects non-verification cmd: ${nonVerify}`);
}

// 8. Abnormal outcome with 0 mutations STILL shows card — and NEVER falsely says "Files were changed"
{
  const t = new EvidenceTracker();
  t.feed({ type: "done", outcome: "protocol-collapsed" });
  const s = t.snapshot();
  assert(s.shouldShow === true, "protocol-collapsed still surfaces Evidence Card");
  assert(s.cause && !s.cause.includes("Files were changed"), `protocol-collapsed with 0 mutations gives honest cause (got: ${s.cause})`);
}

// 9. Plan Mode with 0 mutations NEVER shows spurious "No verification run / Files were changed" card
{
  for (const oc of ["completed", "unverified"]) {
    const t = new EvidenceTracker();
    t.feed({ type: "tool-start", id: "p1", name: "plan", args: { objective: "صفحة CanAgent" } });
    t.feed({ type: "tool-done", id: "p1", seq: 2, meta: {} });
    t.finalTextNote("تم التخطيط الكامل لصفحة ويب إبداعية.");
    t.feed({ type: "done", outcome: oc, mode: "plan" });
    const s = t.snapshot();
    assert(s.shouldShow === false, `Plan Mode (${oc}) with 0 mutations hides Evidence Card`);
    assert(!s.cause || !s.cause.includes("Files were changed"), `Plan Mode (${oc}) never claims Files were changed`);
  }
}

// 10. Newly created file expanded via follow-up edits accumulates true net lines (+1341 -0)
{
  const t = new EvidenceTracker("C:\\Users\\Dev\\Desktop\\88");
  t.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "C:\\Users\\Dev\\Desktop\\88\\index.html" } });
  t.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 535, del: 0 } });
  t.feed({ type: "tool-start", id: "e1", name: "edit", args: { path: "C:\\Users\\Dev\\Desktop\\88\\index.html" } });
  t.feed({ type: "tool-done", id: "e1", seq: 4, meta: { addedLines: 178, removedLines: 1 } });
  t.feed({ type: "tool-start", id: "e2", name: "edit", args: { path: "index.html" } });
  t.feed({ type: "tool-done", id: "e2", seq: 6, meta: { addedLines: 353, removedLines: 1 } });
  t.feed({ type: "tool-start", id: "e3", name: "edit", args: { path: "index.html" } });
  t.feed({ type: "tool-done", id: "e3", seq: 8, meta: { addedLines: 278, removedLines: 1 } });
  t.feed({ type: "done", outcome: "completed", mode: "build" });
  const s = t.snapshot();
  assert(
    s.files.length === 1 && s.files[0].path === "index.html" && s.files[0].added === 1341 && s.files[0].removed === 0,
    `newly created file + follow-up edits tracks true net size (+1341 -0, got: ${JSON.stringify(s.files)})`,
  );
}

// 11. Python localhost HTTP probe (urllib.request / requests.get) verified on 200 and strictly FAILED on 500/ConnectionRefused
{
  const cmd = `python -c "import urllib.request; r = urllib.request.urlopen('http://127.0.0.1:8765/'); print(f'Status: {r.status}')"`;
  assert(ev.VERIFICATION_CMD_RE.test(cmd), "backend VERIFICATION_CMD_RE recognizes Python urllib.request localhost HTTP probe");
  assert(ev.verificationOutputOk("stdout:\nStatus: 200\nLength: 52600 bytes\nexit code: 0 (success)"), "backend verificationOutputOk accepts Status: 200");
  assert(!ev.verificationOutputOk("stdout:\nStatus: 500\nexit code: 0 (success)"), "backend verificationOutputOk rejects Status: 500");
  assert(!ev.verificationOutputOk("stderr:\nConnectionRefusedError: [WinError 10061]\nexit code: 0 (success)"), "backend verificationOutputOk rejects ConnectionRefusedError");
  assert(!ev.currentRoundFailedSig(["ERROR: your write call for \"the target file\" was CUT OFF mid-string by the output token ceiling (maxTokens=6144)"]), "maxTokens write cutoff does NOT poison currentRoundFailedSig / hadPriorFailure");

  const tOk = new EvidenceTracker();
  tOk.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  tOk.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 1200, del: 0 } });
  tOk.feed({ type: "tool-start", id: "b1", name: "bash", args: { command: cmd } });
  tOk.feed({ type: "tool-done", id: "b1", seq: 4, meta: { outputPreview: "stdout:\nStatus: 200\nLength: 52600 bytes\nexit code: 0 (success)" } });
  tOk.feed({ type: "done", outcome: "completed", mode: "build" });
  const sOk = tOk.snapshot();
  assert(sOk.kind === "verified" && sOk.greenLive === true && sOk.status === "Verified: HTTP 200 · exit 0", `UI EvidenceTracker verifies Python urllib HTTP 200 (got: ${sOk.status})`);

  const tBad = new EvidenceTracker();
  tBad.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  tBad.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 1200, del: 0 } });
  tBad.feed({ type: "tool-start", id: "b1", name: "bash", args: { command: cmd } });
  tBad.feed({ type: "tool-done", id: "b1", seq: 4, meta: { outputPreview: "stdout:\nStatus: 500\nexit code: 0 (success)" } });
  tBad.feed({ type: "done", outcome: "completed", mode: "build" });
  assert(tBad.snapshot().kind === "failed" && !tBad.snapshot().greenLive, "UI EvidenceTracker rejects Python urllib HTTP 500");
}

// 12. buildBashOutputPreview preserves test summary even when long trailing stderr warnings push it out of tail
{
  const longOutput =
    "stdout:\n" +
    "collecting ... collected 19 items\n" +
    "tests/test_app.py::test_case PASSED\n".repeat(16) +
    "============================= 19 passed in 0.40s ==============================\n" +
    "stderr:\n" +
    "DeprecationWarning: some very long trailing framework warning text. ".repeat(12) +
    "\nexit code: 0 (success)";
  const preview = ev.buildBashOutputPreview(longOutput);
  assert(preview.includes("19 passed in 0.40s") && preview.includes("exit code: 0 (success)"), "buildBashOutputPreview keeps test summary despite long trailing stderr warnings");
  const t = new EvidenceTracker();
  t.feed({ type: "tool-start", id: "b1", name: "bash", args: { command: "python -m pytest -v" } });
  t.feed({ type: "tool-done", id: "b1", seq: 2, meta: { outputPreview: preview } });
  const s = t.snapshot();
  assert(s.status === "Verified: 19 passed · exit 0", `Evidence Card renders exact test count instead of generic exit code (got: ${s.status})`);
}

// 13. Browser DOM Health formatter + EvidenceTracker pass/fail wiring
{
  const { formatDomHealthReport } = require("../dist/plugins/browser/cdp.js");
  const okRes = formatDomHealthReport({
    consoleErrors: [],
    bodyTextLen: 420,
    totalImgs: 6,
    visibleImgs: 6,
    brokenImgs: [],
    hiddenImgs: 0,
    overflowPx: 0,
  });
  assert(!okRes.hasCriticalIssues && okRes.text.includes("[DOM HEALTH] OK") && okRes.text.includes("6/6 images"), `formatDomHealthReport OK: ${okRes.text}`);

  const modalRes = formatDomHealthReport({
    consoleErrors: [],
    bodyTextLen: 300,
    totalImgs: 5,
    visibleImgs: 4,
    brokenImgs: [],
    hiddenImgs: 1,
    overflowPx: 0,
  });
  assert(!modalRes.hasCriticalIssues && modalRes.text.includes("1 hidden/offscreen"), "partial hidden image (modal/drawer) stays informational OK");

  const failRes = formatDomHealthReport({
    consoleErrors: ["ReferenceError: renderCart is not defined (line 42)"],
    bodyTextLen: 200,
    totalImgs: 10,
    visibleImgs: 0,
    brokenImgs: ["missing.png"],
    hiddenImgs: 10,
    overflowPx: 0,
  });
  assert(
    failRes.hasCriticalIssues &&
    failRes.text.includes("[DOM HEALTH] ISSUES DETECTED:") &&
    failRes.text.includes("ReferenceError: renderCart") &&
    failRes.text.includes("Broken images (1/10)") &&
    failRes.text.includes("All 10 <img>"),
    "formatDomHealthReport flags JS errors, broken images, and all-hidden images",
  );

  // EvidenceTracker marks local browser_snapshot FAILED when DOM HEALTH reports issues, and VERIFIED once clean
  const tFail = new EvidenceTracker();
  tFail.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  tFail.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 100, del: 0 } });
  tFail.feed({ type: "tool-start", id: "n1", name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } });
  tFail.feed({ type: "tool-done", id: "n1", seq: 4, meta: {} });
  tFail.feed({ type: "tool-start", id: "s1", name: "browser_snapshot", args: {} });
  tFail.feed({ type: "tool-done", id: "s1", seq: 6, meta: { outputPreview: failRes.text, domHealthOk: false } });
  tFail.feed({ type: "done", outcome: "completed", mode: "build" });
  const snapFail = tFail.snapshot();
  assert(snapFail.kind === "failed" && !snapFail.greenLive && snapFail.cause.includes("ReferenceError"), `EvidenceTracker fails on broken DOM/console snapshot (got: ${snapFail.kind}, ${snapFail.status})`);

  const tOk = new EvidenceTracker();
  tOk.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "index.html" } });
  tOk.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 100, del: 0 } });
  tOk.feed({ type: "tool-start", id: "n1", name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } });
  tOk.feed({ type: "tool-done", id: "n1", seq: 4, meta: {} });
  tOk.feed({ type: "tool-start", id: "s1", name: "browser_snapshot", args: {} });
  tOk.feed({ type: "tool-done", id: "s1", seq: 6, meta: { outputPreview: okRes.text, domHealthOk: true } });
  tOk.feed({ type: "done", outcome: "completed", mode: "build" });
  const snapOk = tOk.snapshot();
  assert(snapOk.kind === "verified" && snapOk.greenLive, "EvidenceTracker verifies clean DOM HEALTH browser_snapshot");
}

console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
process.exit(fail === 0 ? 0 : 1);
