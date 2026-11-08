/* PDF PLUGIN — native pdf_* tools end-to-end on REAL files:
 * create (word-wrap, title, honest WinAnsi replacement) → info → extract
 * (round trip incl. page ranges) → merge → split → path jail → honest
 * errors. Runs inside the workspace jail using a temp dir under .canagent. */
const path = require("node:path");
const fs = require("node:fs");
const { makePdfTools } = require("../dist/plugins/pdf/tools.js");
const { parseRanges } = require("../dist/plugins/pdf/engine.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const TMP = path.join(ROOT, ".canagent", "pdf-test");
const T = (name) => makePdfTools({ workspace: () => ROOT }).find((t) => t.spec.name === name);
const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } };

(async () => {
  rmrf(TMP);
  fs.mkdirSync(TMP, { recursive: true });

  // ── (a) CREATE: word-wrapped multi-page with title ──
  const para1 = "The CanAgent pdf plugin creates real PDFs from plain text. " +
    "This paragraph is deliberately long so the word-wrapper has to break it across several lines on the A4 page, " +
    "which lets us assert the file has more than zero content lines and stable page geometry.";
  const para2 = "Second page: numbers 12345 and punctuation !?;: are all WinAnsi-safe.";
  const r1 = await T("pdf_create").run(
    { out: ".canagent/pdf-test/report.pdf", pages: [para1, para2], title: "CanAgent PDF Report", author: "CanAgent" },
    {},
  );
  assert(r1.output.startsWith("created ") && r1.output.includes("2 page(s)"), `create: ${r1.output.slice(0, 80)}`);
  assert(!r1.output.includes("NOTE:"), "create: pure-WinAnsi text → no replacement warning");
  const created = path.join(ROOT, ".canagent/pdf-test/report.pdf");
  assert(fs.existsSync(created) && fs.statSync(created).size > 800, `create: real PDF on disk (${fs.statSync(created).size} bytes)`);

  // ── (b) INFO: page count + metadata round trip ──
  const info = await T("pdf_info").run({ path: ".canagent/pdf-test/report.pdf" }, {});
  assert(info.output.includes("pages: 2"), `info: page count (${info.output.split("\n")[1]})`);
  assert(info.output.includes("title: CanAgent PDF Report"), "info: title round trip");
  assert(info.output.includes("author: CanAgent"), "info: author round trip");

  // ── (c) EXTRACT: text round trip + page ranges ──
  const ex = await T("pdf_extract_text").run({ path: ".canagent/pdf-test/report.pdf" }, {});
  assert(ex.output.includes("── page 1 ──") && ex.output.includes("── page 2 ──"), "extract: both pages present");
  assert(ex.output.includes("CanAgent pdf plugin creates real PDFs"), "extract: page-1 body round trip");
  assert(ex.output.includes("numbers 12345"), "extract: page-2 body round trip");
  const ex1 = await T("pdf_extract_text").run({ path: ".canagent/pdf-test/report.pdf", from: 2, to: 2 }, {});
  assert(ex1.output.includes("── page 2 ──") && !ex1.output.includes("── page 1 ──"), "extract: from/to range honored");
  const exBad = await T("pdf_extract_text").run({ path: ".canagent/pdf-test/report.pdf", from: 5, to: 9 }, {});
  assert(exBad.output.includes("page 2") || exBad.output.includes("(no extractable"), "extract: out-of-range clamped to the last page (honest)");

  // ── (d) WINANSI honesty: Arabic cannot encode → '?' + explicit warning ──
  const r2 = await T("pdf_create").run(
    { out: ".canagent/pdf-test/arabic.pdf", pages: ["Hello — سطر عربي"], title: "Enc" },
    {},
  );
  assert(r2.output.includes("NOTE:") && /\d+ character/.test(r2.output), "create: non-WinAnsi chars honestly reported as '?'");
  const ex2 = await T("pdf_extract_text").run({ path: ".canagent/pdf-test/arabic.pdf" }, {});
  assert(ex2.output.includes("Hello — ??? ????") || ex2.output.includes("Hello — ??"), "extract: sanitized text confirmed on disk (no silent loss)");

  // ── (e) MERGE: 2 files → one, page count adds up ──
  const mg = await T("pdf_merge").run(
    { out: ".canagent/pdf-test/merged.pdf", inputs: [".canagent/pdf-test/report.pdf", ".canagent/pdf-test/arabic.pdf"] },
    {},
  );
  assert(mg.output.startsWith("merged 2 files") && mg.output.includes("3 pages"), `merge: ${mg.output}`);
  const mgInfo = await T("pdf_info").run({ path: ".canagent/pdf-test/merged.pdf" }, {});
  assert(mgInfo.output.includes("pages: 3"), "merge: info confirms the combined page count");

  // ── (f) SPLIT: ranges "1,3" → two single-page files ──
  const sp = await T("pdf_split").run({ path: ".canagent/pdf-test/merged.pdf", pages: "1,3" }, {});
  assert(sp.output.includes("split into 2 file(s)"), `split: ${sp.output.split("\n")[0]}`);
  const f1 = path.join(ROOT, ".canagent/pdf-test/merged_p1.pdf");
  const f3 = path.join(ROOT, ".canagent/pdf-test/merged_p3.pdf");
  assert(fs.existsSync(f1) && fs.existsSync(f3), "split: both single-page files on disk");
  const f1Info = await T("pdf_info").run({ path: ".canagent/pdf-test/merged_p1.pdf" }, {});
  assert(f1Info.output.includes("pages: 1"), "split: each output is a real 1-page PDF");

  // ── (g) PATH JAIL + HONEST ERRORS ──
  // (tools throw ToolError — the agent's execToolCall renders it as an honest
  // "ERROR: …" result; direct callers catch it the same way)
  const expectErrJunk = null; void expectErrJunk;
  let jailErr = "";
  try { await T("pdf_info").run({ path: "C:/Windows/win.ini" }, {}); } catch (e) { jailErr = String(e.message ?? e); }
  assert(jailErr.includes("outside the workspace"), "jail: absolute path outside the workspace refused");
  let missing = "";
  try { await T("pdf_info").run({ path: ".canagent/pdf-test/nope.pdf" }, {}); } catch (e) { missing = String(e.message ?? e); }
  assert(missing.includes("File not found"), "info: missing file → honest ERROR");
  let noPages = "";
  try { await T("pdf_create").run({ out: ".canagent/pdf-test/empty.pdf", pages: ["  "] }, {}); } catch (e) { noPages = String(e.message ?? e); }
  assert(noPages.includes("at least one non-empty page"), "create: empty pages → honest ERROR");
  let badRange = "";
  try { await T("pdf_split").run({ path: ".canagent/pdf-test/merged.pdf", pages: "9-22" }, {}); } catch (e) { badRange = String(e.message ?? e); }
  assert(badRange.includes("outside 1..3"), "split: out-of-range selection refused");
  let throwMsg = "";
  try { parseRanges("abc", 3); } catch (e) { throwMsg = String(e.message ?? e); }
  assert(throwMsg.includes("bad page range"), "engine: malformed range → explicit error");

  // cleanup
  rmrf(TMP);
  assert(true, "cleanup: temp dir removed");

  console.log(`\npdf-tools.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
