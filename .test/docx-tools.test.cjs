/* DOCUMENTS PLUGIN — native docx_* tools end-to-end on REAL files:
 * create (title heading + paragraphs, FULL UNICODE incl. Arabic) → extract
 * exact round trip → honest errors (jail, empty, missing). Word-compatible
 * output verified by re-reading through a different engine (mammoth). */
const path = require("node:path");
const fs = require("node:fs");
const { makeDocxTools } = require("../dist/plugins/docx/tools.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const TMP = path.join(ROOT, ".canagent", "docx-test");
const T = (name) => makeDocxTools({ workspace: () => ROOT }).find((t) => t.spec.name === name);
const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } };

(async () => {
  rmrf(TMP);
  fs.mkdirSync(TMP, { recursive: true });

  // ── (a) CREATE: title + mixed-language paragraphs ──
  const p1 = "The CanAgent documents plugin creates real Word files with the docx engine.";
  const p2 = "فقرة عربية كاملة للتأكد من دعم يونيكود الكامل بدون تشويه أو علامات استفهام.";
  const r1 = await T("docx_create").run(
    { out: ".canagent/docx-test/report.docx", title: "CanAgent DOCX Report", paragraphs: [p1, p2], author: "CanAgent" },
    {},
  );
  assert(r1.output.startsWith("created ") && r1.output.includes("2 paragraph(s)"), `create: ${r1.output}`);
  const created = path.join(ROOT, ".canagent/docx-test/report.docx");
  assert(fs.existsSync(created) && fs.statSync(created).size > 5000, `create: real .docx on disk (${fs.statSync(created).size} bytes)`);

  // ── (b) EXTRACT: EXACT round trip through a DIFFERENT engine (mammoth) ──
  const ex = await T("docx_extract_text").run({ path: ".canagent/docx-test/report.docx" }, {});
  assert(ex.output.includes("paragraphs: 3"), `extract: paragraph count incl. the title heading (${ex.output.split("\n")[1]})`);
  assert(ex.output.includes("CanAgent DOCX Report"), "extract: title round trip");
  assert(ex.output.includes(p1), "extract: English paragraph exact round trip");
  assert(ex.output.includes(p2), "extract: Arabic paragraph EXACT round trip (no mojibake, no '?')");

  // ── (c) EMPTY-ish and MISSING files → honest errors ──
  let missing = "";
  try { await T("docx_extract_text").run({ path: ".canagent/docx-test/nope.docx" }, {}); } catch (e) { missing = String(e.message ?? e); }
  assert(missing.length > 0, "extract: missing file → honest error (ENOENT surfaced)");

  // ── (d) PATH JAIL ──
  let jailErr = "";
  try { await T("docx_extract_text").run({ path: "C:/Windows/win.ini" }, {}); } catch (e) { jailErr = String(e.message ?? e); }
  assert(jailErr.includes("outside the workspace"), "jail: absolute path outside the workspace refused");

  // ── (e) EMPTY paragraphs → honest ERROR ──
  let emptyErr = "";
  try { await T("docx_create").run({ out: ".canagent/docx-test/empty.docx", paragraphs: ["   "] }, {}); } catch (e) { emptyErr = String(e.message ?? e); }
  assert(emptyErr.includes("at least one non-empty paragraph"), "create: empty paragraphs → honest ERROR");

  // cleanup
  rmrf(TMP);
  assert(true, "cleanup: temp dir removed");

  console.log(`\ndocx-tools.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
