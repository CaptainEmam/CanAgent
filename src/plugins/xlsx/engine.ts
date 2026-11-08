/* ── NATIVE SPREADSHEETS PLUGIN — engine layer ─────────────────────────
 * Real .xlsx read/create/append on top of exceljs 4.4.0 (MIT), vendored in
 * .tools/office-engines/node_modules/ (the wipe-proof vault — same pattern
 * as the pdf engines). Formulas: exceljs exposes the CACHED result when the
 * file was saved by a real spreadsheet app; a file we WROTE carries only the
 * formula (no recalculation engine) — surfaced honestly. Path jail reused
 * from the pdf engine. */

import path from "node:path";
import { ToolError } from "../../types";
import { pdfPath } from "../pdf/engine";

const VENDOR_ROOT = path.resolve(__dirname, "..", "..", "..", ".tools", "office-engines", "node_modules");
let excelJsCache: any = null;
function exceljs(): any {
  if (excelJsCache) return excelJsCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    excelJsCache = require(path.join(VENDOR_ROOT, "exceljs"));
    return excelJsCache;
  } catch {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      excelJsCache = require("exceljs");
      return excelJsCache;
    } catch {
      throw new ToolError("spreadsheet engines are not available — vendor missing (.tools/office-engines) and node_modules wiped; restore with: npm install exceljs");
    }
  }
}

/** Flatten one exceljs cell value into a plain, model-readable value. */
function cellValue(v: unknown): unknown {
  if (v === null || v === undefined) return "";
  if (typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  if (o.richText && Array.isArray(o.richText)) {
    return (o.richText as Array<{ text?: string }>).map((rt) => rt.text ?? "").join("");
  }
  if (typeof o.formula === "string") {
    // cached result when the file was saved by a real spreadsheet app
    return { formula: o.formula, cached: o.result ?? null };
  }
  if (typeof o.hyperlink === "string") return { text: o.text ?? "", link: o.hyperlink };
  if (o.text !== undefined) return o.text;
  if (o.result !== undefined) return o.result;
  return JSON.stringify(o);
}

/** Read a worksheet into a dense 2D array (strings/numbers kept; empties ""). */
export function sheetToRows(ws: any, maxRows = 500, maxCols = 60): unknown[][] {
  const rows: unknown[][] = [];
  const rowCount = Math.min(ws.rowCount || 0, maxRows);
  const colCount = Math.min(ws.columnCount || 0, maxCols);
  for (let r = 1; r <= rowCount; r++) {
    const row = ws.getRow(r);
    const out: unknown[] = [];
    for (let c = 1; c <= colCount; c++) out.push(cellValue(row.getCell(c).value));
    rows.push(out);
  }
  return rows;
}

export interface SheetMeta {
  name: string;
  rows: number;
  cols: number;
}

export async function xlsxInfo(workspace: string, p: string): Promise<{ file: string; bytes: number; sheets: SheetMeta[] }> {
  const abs = pdfPath(workspace, p);
  const wb = new (exceljs().Workbook)();
  try {
    await wb.xlsx.readFile(abs);
  } catch (e) {
    throw new ToolError(`not a readable .xlsx (${p}): ${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
  const sheets: SheetMeta[] = wb.worksheets.map((ws: any) => ({
    name: ws.name,
    rows: ws.rowCount || 0,
    cols: ws.columnCount || 0,
  }));
  let bytes = 0;
  try { bytes = require("node:fs").statSync(abs).size; } catch { /* deleted mid-read */ }
  return { file: abs, bytes, sheets };
}

export async function xlsxRead(
  workspace: string,
  p: string,
  sheet: string | undefined,
  maxRows: number,
): Promise<{ sheet: string; rows: unknown[][]; truncated: boolean }> {
  const abs = pdfPath(workspace, p);
  const wb = new (exceljs().Workbook)();
  try {
    await wb.xlsx.readFile(abs);
  } catch (e) {
    throw new ToolError(`not a readable .xlsx (${p}): ${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
  const ws = sheet ? wb.getWorksheet(sheet) : wb.worksheets[0];
  if (!ws) {
    throw new ToolError(`sheet "${sheet}" not found — available: ${wb.worksheets.map((w: any) => w.name).join(", ")}`);
  }
  const rows = sheetToRows(ws, maxRows);
  const truncated = (ws.rowCount || 0) > maxRows;
  return { sheet: ws.name, rows, truncated };
}

/** Normalize a row array: objects → values; anything else → primitives. */
function normRow(row: unknown[]): unknown[] {
  return (Array.isArray(row) ? row : [row]).map((v) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "object") return JSON.stringify(v);
    return v as string | number | boolean;
  });
}

export async function xlsxCreate(
  workspace: string,
  outPath: string,
  sheetName: string,
  rows: unknown[][],
  headers: boolean,
): Promise<{ file: string; rows: number; sheet: string }> {
  const out = pdfPath(workspace, outPath, "out path");
  if (!rows.length) throw new ToolError("xlsx_create needs at least one row");
  const wb = new (exceljs().Workbook)();
  const ws = wb.addWorksheet(sheetName || "Sheet1");
  for (const row of rows) ws.addRow(normRow(row));
  if (headers && rows.length) {
    const head = ws.getRow(1);
    head.font = { bold: true };
    head.alignment = { vertical: "middle" };
  }
  await wb.xlsx.writeFile(out);
  return { file: out, rows: rows.length, sheet: ws.name };
}

export async function xlsxAppend(
  workspace: string,
  p: string,
  sheet: string | undefined,
  rows: unknown[][],
): Promise<{ file: string; appended: number; firstRow: number; sheet: string }> {
  const abs = pdfPath(workspace, p);
  if (!rows.length) throw new ToolError("xlsx_append needs at least one row");
  const wb = new (exceljs().Workbook)();
  try {
    await wb.xlsx.readFile(abs);
  } catch (e) {
    throw new ToolError(`not a readable .xlsx (${p}): ${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
  const ws = sheet ? wb.getWorksheet(sheet) : wb.worksheets[0];
  if (!ws) throw new ToolError(`sheet "${sheet}" not found — available: ${wb.worksheets.map((w: any) => w.name).join(", ")}`);
  const firstRow = (ws.actualRowCount || 0) + 1;
  for (const row of rows) ws.addRow(normRow(row));
  await wb.xlsx.writeFile(abs);
  return { file: abs, appended: rows.length, firstRow, sheet: ws.name };
}
