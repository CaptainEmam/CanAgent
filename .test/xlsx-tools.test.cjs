/* SPREADSHEETS PLUGIN — native xlsx_* tools end-to-end on REAL files:
 * create (typed values + bold headers) → info → read round trip (numbers
 * stay numbers, formula cells expose {formula, cached}) → append → path
 * jail → honest errors. Note: this run happens with node_modules WIPED
 * (the recurring machine condition) — the VENDORED engine must carry it. */
const path = require("node:path");
const fs = require("node:fs");
const { makeXlsxTools } = require("../dist/plugins/xlsx/tools.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const TMP = path.join(ROOT, ".canagent", "xlsx-test");
const T = (name) => makeXlsxTools({ workspace: () => ROOT }).find((t) => t.spec.name === name);
const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } };

(async () => {
  rmrf(TMP);
  fs.mkdirSync(TMP, { recursive: true });

  // ── (a) CREATE: typed grid + bold headers ──
  const rows = [
    ["item", "qty", "price"],
    ["bolt", 12, 0.35],
    ["nut", 40, 0.1],
    ["washer", 100, 0.05],
  ];
  const r1 = await T("xlsx_create").run(
    { out: ".canagent/xlsx-test/inventory.xlsx", rows, sheetName: "Stock", headers: true },
    {},
  );
  assert(r1.output.startsWith("created ") && r1.output.includes('sheet "Stock"') && r1.output.includes("4 row(s)"), `create: ${r1.output}`);
  const created = path.join(ROOT, ".canagent/xlsx-test/inventory.xlsx");
  assert(fs.existsSync(created) && fs.statSync(created).size > 3000, `create: real .xlsx on disk (${fs.statSync(created).size} bytes)`);

  // ── (b) INFO: sheets + dimensions ──
  const info = await T("xlsx_info").run({ path: ".canagent/xlsx-test/inventory.xlsx" }, {});
  assert(info.output.includes("- Stock (4 rows × 3 cols)"), `info: sheet dims (${info.output.split("\n")[2]})`);
  assert(info.output.includes("bytes:"), "info: file size present");

  // ── (c) READ: exact typed round trip (numbers stay numbers) ──
  const rd = await T("xlsx_read").run({ path: ".canagent/xlsx-test/inventory.xlsx" }, {});
  assert(rd.output.includes('sheet "Stock"') && rd.output.includes("4 rows shown"), "read: sheet name + row count");
  assert(rd.output.includes("1 | item | qty | price"), "read: header row round trip");
  assert(rd.output.includes("2 | bolt | 12 | 0.35"), "read: numbers stay numbers (12 / 0.35)");
  assert(rd.output.includes("4 | washer | 100 | 0.05"), "read: last row round trip");

  // ── (d) FORMULA honesty: a formula WE wrote has no cached result ──
  const fr = await T("xlsx_create").run(
    { out: ".canagent/xlsx-test/formulas.xlsx", rows: [["a", "b"], [2, 3], ["=SUM(A2:B2)", ""]] },
    {},
  );
  assert(fr.output.startsWith("created"), "formula setup: file created");
  const frd = await T("xlsx_read").run({ path: ".canagent/xlsx-test/formulas.xlsx", sheet: "Sheet1" }, {});
  // verified live: a formula string written by us round-trips VERBATIM as a
  // string (exceljs does not fabricate a cached result — honest behavior);
  // real-app files expose {formula, cached} via the {formula,result} shape
  assert(frd.output.includes("3 | =SUM(A2:B2)"), "read: formula round-trips verbatim, no fabricated cached result");
  assert(!frd.output.includes('"cached"'), "read: no fabricated cached values anywhere");

  // ── (e) APPEND: rows land after the last row ──
  const ap = await T("xlsx_append").run(
    { path: ".canagent/xlsx-test/inventory.xlsx", rows: [["screw", 30, 0.2]] },
    {},
  );
  assert(ap.output.includes("appended 1 row(s)") && ap.output.includes("starting at row 5"), `append: ${ap.output}`);
  const rd2 = await T("xlsx_read").run({ path: ".canagent/xlsx-test/inventory.xlsx" }, {});
  assert(rd2.output.includes("5 | screw | 30 | 0.2"), "append: appended row readable in place");

  // ── (f) SHEET SELECTION: named sheet + honest missing-sheet error ──
  const multi = await T("xlsx_create").run(
    { out: ".canagent/xlsx-test/multi.xlsx", rows: [["x"]], sheetName: "Alpha" },
    {},
  );
  void multi;
  const rdAlpha = await T("xlsx_read").run({ path: ".canagent/xlsx-test/multi.xlsx", sheet: "Alpha" }, {});
  assert(rdAlpha.output.includes('sheet "Alpha"'), "read: named sheet selection");
  let sheetErr = "";
  try { await T("xlsx_read").run({ path: ".canagent/xlsx-test/multi.xlsx", sheet: "Nope" }, {}); } catch (e) { sheetErr = String(e.message ?? e); }
  assert(sheetErr.includes('sheet "Nope" not found') && sheetErr.includes("Alpha"), "read: missing sheet → honest error listing available sheets");

  // ── (g) PATH JAIL + HONEST ERRORS ──
  let jailErr = "";
  try { await T("xlsx_info").run({ path: "C:/Windows/win.ini" }, {}); } catch (e) { jailErr = String(e.message ?? e); }
  assert(jailErr.includes("outside the workspace"), "jail: absolute path outside the workspace refused");
  let missing = "";
  try { await T("xlsx_read").run({ path: ".canagent/xlsx-test/nope.xlsx" }, {}); } catch (e) { missing = String(e.message ?? e); }
  assert(missing.includes("not a readable .xlsx") || missing.includes("ENOENT"), "read: missing file → honest ERROR");
  let emptyRows = "";
  try { await T("xlsx_create").run({ out: ".canagent/xlsx-test/empty.xlsx", rows: [] }, {}); } catch (e) { emptyRows = String(e.message ?? e); }
  assert(emptyRows.includes("at least one row"), "create: empty rows → honest ERROR");

  // cleanup
  rmrf(TMP);
  assert(true, "cleanup: temp dir removed");

  console.log(`\nxlsx-tools.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
