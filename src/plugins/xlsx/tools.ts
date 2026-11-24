/* ── NATIVE SPREADSHEETS PLUGIN — the xlsx_* tool family ───────────────
 * Registered by PluginHost as the built-in "spreadsheets" plugin (subject to
 * plugins.allow). Reads (info/read) ungated; writes (create/append) ride the
 * "write" permission gate, paths jailed to the workspace. Engine: exceljs
 * (MIT), vendored. Formula cells carry their formula + cached result — a
 * file WE wrote has no cached result (no recalculation engine) and the tool
 * says so honestly. */

import type { Tool, ToolResult } from "../../types";
import { xlsxAppend, xlsxCreate, xlsxInfo, xlsxRead } from "./engine";

export interface XlsxToolOpts {
  workspace: () => string;
}

const str = (v: unknown): string => String(v ?? "").trim();
const bool = (v: unknown): boolean =>
  v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
const rowsOf = (v: unknown): unknown[][] => {
  let raw: unknown = v;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try { raw = JSON.parse(trimmed); } catch { /* fall through to error below */ }
    }
  }
  if (!Array.isArray(raw)) throw new Error("rows must be an array of arrays");
  return raw.map((r) => (Array.isArray(r) ? r : [r]));
};

export function makeXlsxTools(opts: XlsxToolOpts): Tool[] {
  const tools: Tool[] = [];
  const ws = () => opts.workspace();

  tools.push({
    spec: {
      name: "xlsx_info",
      description:
        "[spreadsheets plugin] Inspect an .xlsx WITHOUT dumping it: sheet names + row/column counts + file size. args: path.",
      parameters: { path: "xlsx path inside the workspace (required)" },
    },
    run: async (args): Promise<ToolResult> => {
      const p = str(args.path);
      if (!p) return { output: 'ERROR: xlsx_info needs {"path":"file.xlsx"}' };
      const i = await xlsxInfo(ws(), p);
      return {
        output: `${i.file}\nbytes: ${i.bytes}\nsheets:\n` +
          i.sheets.map((s) => `  - ${s.name} (${s.rows} rows × ${s.cols} cols)`).join("\n"),
      };
    },
  });

  tools.push({
    spec: {
      name: "xlsx_read",
      description:
        "[spreadsheets plugin] Read sheet data as a JSON grid (first row often headers). Formula cells come back as " +
        '{formula, cached}. args: path, sheet? (default first), maxRows? (default 200).',
      parameters: {
        path: "xlsx path inside the workspace (required)",
        sheet: "sheet name (optional, default first sheet)",
        maxRows: "max rows to return 1-1000 (optional, default 200)",
      },
    },
    run: async (args): Promise<ToolResult> => {
      const p = str(args.path);
      if (!p) return { output: 'ERROR: xlsx_read needs {"path":"file.xlsx"}' };
      const maxRows = Math.max(1, Math.min(1000, Number(args.maxRows) || 200));
      const r = await xlsxRead(ws(), p, str(args.sheet) || undefined, maxRows);
      const body = r.rows.map((row, i) => `${String(i + 1).padStart(3)} | ${row.map((c) => (typeof c === "object" ? JSON.stringify(c) : String(c))).join(" | ")}`).join("\n");
      return {
        output: `sheet "${r.sheet}" (${r.rows.length} rows shown${r.truncated ? `, TRUNCATED — more rows exist, raise maxRows` : ""}):\n` + body,
      };
    },
  });

  tools.push({
    spec: {
      name: "xlsx_create",
      description:
        "[spreadsheets plugin] Create an .xlsx from a JSON grid (numbers/strings kept as typed). args: out, rows " +
        "(array of arrays), sheetName? (default Sheet1), headers? true = bold first row. " +
        "NOTE: formulas written by this tool carry NO cached result — real spreadsheet apps recalculate on open.",
      parameters: {
        out: "output .xlsx path inside the workspace (required)",
        rows: 'array of arrays, e.g. [["name","qty"],["bolt",12]] (required)',
        sheetName: "sheet name (optional)",
        headers: "true = style the first row as bold headers (optional)",
      },
      needsPermission: "write",
    },
    run: async (args): Promise<ToolResult> => {
      const out = str(args.out);
      if (!out) return { output: 'ERROR: xlsx_create needs {"out":"data.xlsx","rows":[["a",1]]}' };
      const r = await xlsxCreate(ws(), out, str(args.sheetName) || "Sheet1", rowsOf(args.rows), bool(args.headers));
      return { output: `created ${r.file} — sheet "${r.sheet}", ${r.rows} row(s)` };
    },
  });

  tools.push({
    spec: {
      name: "xlsx_append",
      description:
        "[spreadsheets plugin] Append rows to an existing .xlsx (after its last row) and save in place. " +
        "args: path, rows (array of arrays), sheet? (default first).",
      parameters: {
        path: "xlsx path inside the workspace (required)",
        rows: "array of arrays to append (required)",
        sheet: "sheet name (optional, default first sheet)",
      },
      needsPermission: "write",
    },
    run: async (args): Promise<ToolResult> => {
      const p = str(args.path);
      if (!p) return { output: 'ERROR: xlsx_append needs {"path":"file.xlsx","rows":[["a",1]]}' };
      const r = await xlsxAppend(ws(), p, str(args.sheet) || undefined, rowsOf(args.rows));
      return { output: `appended ${r.appended} row(s) to "${r.sheet}" starting at row ${r.firstRow} — ${r.file}` };
    },
  });

  return tools;
}
