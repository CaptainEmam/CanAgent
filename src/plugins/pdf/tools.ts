/* ── NATIVE PDF PLUGIN — the pdf_* tool family ─────────────────────────
 * Registered by PluginHost as the built-in "pdf" plugin (subject to
 * plugins.allow). Reads (info/extract) are ungated; every WRITE (create/
 * merge/split) rides the "write" permission gate and stays jailed inside
 * the workspace. Engines: pdf-lib (MIT) + pdfjs-dist legacy (Apache-2.0). */

import type { Tool, ToolResult } from "../../types";
import { createPdf, extractText, infoPdf, mergePdfs, splitPdf } from "./engine";

export interface PdfToolOpts {
  workspace: () => string;
}

const str = (v: unknown): string => String(v ?? "").trim();
// FORGIVING (live office E2E 07/11: the model sent `pages` as a plain string
// and the raw TypeError sent it npm-install rabbit-holing). A string becomes
// a one-element array; arrays are item-normalized.
const list = (v: unknown): string[] => {
  if (v === undefined || v === null || String(v).trim() === "") return [];
  let raw: unknown = v;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) raw = parsed;
      } catch { /* treat as single-element plain string */ }
    }
  }
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr.map((x) => String(x ?? "").trim()).filter(Boolean);
};

export function makePdfTools(opts: PdfToolOpts): Tool[] {
  const tools: Tool[] = [];
  const ws = () => opts.workspace();

  tools.push({
    spec: {
      name: "pdf_create",
      description:
        "[pdf plugin] Create a TEXT PDF (A4, word-wrapped, Helvetica — WinAnsi; non-representable chars become '?', count reported). " +
        "args: out (path), pages (array of paragraph strings, one per page), title?, author?, fontSize? (6-28).",
      parameters: {
        out: "output .pdf path inside the workspace (required)",
        pages: "array of paragraph strings — one array entry per page (required)",
        title: "document title printed on the first page (optional)",
        author: "metadata author (optional)",
        fontSize: "body font size 6-28 (optional, default 11)",
      },
      needsPermission: "write",
    },
    run: async (args): Promise<ToolResult> => {
      const out = str(args.out);
      const pages = list(args.pages);
      if (!out) return { output: 'ERROR: pdf_create needs {"out":"report.pdf","pages":["paragraph one","paragraph two"]}' };
      const r = await createPdf(ws(), out, pages, {
        title: str(args.title) || undefined,
        author: str(args.author) || undefined,
        fontSize: args.fontSize === undefined ? undefined : Number(args.fontSize),
      });
      const warn = r.replaced ? ` NOTE: ${r.replaced} character(s) outside WinAnsi were written as '?' — the standard fonts cannot encode them.` : "";
      return { output: `created ${r.file} (${r.pages} page(s), ${r.bytes} bytes).${warn}` };
    },
  });

  tools.push({
    spec: {
      name: "pdf_info",
      description:
        "[pdf plugin] Inspect a PDF WITHOUT loading it into the conversation: page count, title/author/creator, " +
        "file size, encrypted flag. args: path.",
      parameters: { path: "pdf path inside the workspace (required)" },
    },
    run: async (args): Promise<ToolResult> => {
      const p = str(args.path);
      if (!p) return { output: 'ERROR: pdf_info needs {"path":"file.pdf"}' };
      const i = await infoPdf(ws(), p);
      return {
        output: `${i.file}\nbytes: ${i.bytes} · pages: ${i.pageCount} · encrypted: ${i.encrypted}` +
          `\ntitle: ${i.title || "(none)"} · author: ${i.author || "(none)"} · creator: ${i.creator || "(none)"}`,
      };
    },
  });

  tools.push({
    spec: {
      name: "pdf_extract_text",
      description:
        "[pdf plugin] Extract TEXT from a PDF (pdfjs) — pages from/to 1-based (defaults: all). Output is capped; " +
        "narrow the range for big documents. Scanned/image-only PDFs yield empty text (no OCR — stated honestly).",
      parameters: {
        path: "pdf path inside the workspace (required)",
        from: "first page 1-based (optional)",
        to: "last page 1-based inclusive (optional)",
      },
    },
    run: async (args): Promise<ToolResult> => {
      const p = str(args.path);
      if (!p) return { output: 'ERROR: pdf_extract_text needs {"path":"file.pdf"}' };
      const r = await extractText(ws(), p, args.from === undefined ? undefined : Number(args.from), args.to === undefined ? undefined : Number(args.to));
      const parts = r.pages.map((pg) => `── page ${pg.page} ──\n${pg.text || "(no extractable text — image-only page?)"}`);
      let out = parts.join("\n\n");
      if (out.length > 40_000) out = out.slice(0, 40_000) + "\n…[truncated — re-run with a narrower from/to range]";
      return { output: out || "(no extractable text — the PDF is likely scanned images; OCR is not available)" };
    },
  });

  tools.push({
    spec: {
      name: "pdf_merge",
      description:
        "[pdf plugin] Merge 2+ PDFs into one (page order = inputs order). args: out, inputs (array of paths).",
      parameters: {
        out: "output .pdf path (required)",
        inputs: "array of 2+ input pdf paths inside the workspace (required)",
      },
      needsPermission: "write",
    },
    run: async (args): Promise<ToolResult> => {
      const out = str(args.out);
      const inputs = list(args.inputs);
      if (!out) return { output: 'ERROR: pdf_merge needs {"out":"merged.pdf","inputs":["a.pdf","b.pdf"]}' };
      const r = await mergePdfs(ws(), out, inputs);
      return { output: `merged ${inputs.length} files → ${r.file} (${r.pages} pages, ${r.bytes} bytes)` };
    },
  });

  tools.push({
    spec: {
      name: "pdf_split",
      description:
        '[pdf plugin] Split a PDF into single-page files for the given pages ("1-3,5" — 1-based). ' +
        "Outputs <name>_p<N>.pdf next to the source (or outDir). args: path, pages, outDir?.",
      parameters: {
        path: "pdf path inside the workspace (required)",
        pages: 'page selection "1-3,5" (required)',
        outDir: "output directory inside the workspace (optional)",
      },
      needsPermission: "write",
    },
    run: async (args): Promise<ToolResult> => {
      const p = str(args.path);
      const pages = str(args.pages);
      if (!p || !pages) return { output: 'ERROR: pdf_split needs {"path":"file.pdf","pages":"1-3,5"}' };
      const r = await splitPdf(ws(), p, pages, str(args.outDir) || undefined);
      return { output: `split into ${r.files.length} file(s):\n` + r.files.map((f) => `  ${f.file} (page ${f.pages.join(",")})`).join("\n") };
    },
  });

  return tools;
}
