/* ── NATIVE PDF PLUGIN — engine layer ──────────────────────────────────
 * Real PDF create/inspect/extract/merge/split on top of two permissive
 * engines: pdf-lib 1.17.1 (MIT — create/merge/split) and pdfjs-dist 3.11.174
 * legacy CJS build (Apache-2.0 — text extraction; rendering needs a canvas
 * which is deliberately NOT bundled — that stays an honest limitation).
 * Every path is jailed inside the workspace. Text creation uses the
 * standard Helvetica fonts (WinAnsi): non-WinAnsi characters are replaced
 * with '?' and COUNTED honestly — full-Unicode authoring is documented as
 * a limitation (Arabic additionally needs bidi shaping no engine here does). */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ToolError } from "../../types";

/* LAZY + VENDORED ENGINES. Two laws meet here:
 * 1. RESILIENCE (live 07/11): node_modules has been wiped REPEATEDLY on this
 *    machine mid-session — a top-level require crashed EVERY Agent load via
 *    the import chain. Engines load on first use; a missing install yields
 *    an honest ToolError, never a process crash.
 * 2. VENDORED RUNTIME (canagent.cmd law: "node_modules is NOT needed to run
 *    the app at all"): the engines live in .tools/pdf-engines/node_modules/
 *    (same pattern as .tools/typescript and .tools/electron) — the wipe of
 *    node_modules costs nothing at runtime. node_modules stays only as a
 *    dev fallback. */
const VENDOR_ROOT = path.resolve(__dirname, "..", "..", "..", ".tools", "office-engines", "node_modules");
let pdfLibCache: any = null;
function pdfLib(): any {
  if (pdfLibCache) return pdfLibCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    pdfLibCache = require(path.join(VENDOR_ROOT, "pdf-lib"));
    return pdfLibCache;
  } catch {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      pdfLibCache = require("pdf-lib");
      return pdfLibCache;
    } catch {
      throw new ToolError("pdf engines are not available — vendor missing (.tools/pdf-engines) and node_modules wiped; restore with: npm install pdf-lib pdfjs-dist");
    }
  }
}
// Bypass TypeScript's CJS downleveling of `import()` so Node 22 loads ESM `.mjs` natively.
const nativeImport = new Function("spec", "return import(spec);") as (spec: string) => Promise<any>;

let pdfjsCache: any = null;
async function pdfjs(): Promise<any> {
  if (pdfjsCache) return pdfjsCache;
  const vendorMjs = path.join(VENDOR_ROOT, "pdfjs-dist", "legacy", "build", "pdf.mjs");
  const vendorCjs = path.join(VENDOR_ROOT, "pdfjs-dist", "legacy", "build", "pdf.js");
  // 1. Prefer modern ESM pdfjs-dist (>=4.x/5.x) from node_modules or vendor
  try {
    if (fs.existsSync(vendorMjs)) {
      pdfjsCache = await nativeImport(pathToFileURL(vendorMjs).href);
      return pdfjsCache;
    }
  } catch { /* fall through */ }
  try {
    pdfjsCache = await nativeImport("pdfjs-dist/legacy/build/pdf.mjs");
    return pdfjsCache;
  } catch { /* fall through */ }
  // 2. Fallback to legacy CJS pdfjs-dist (3.x) if present
  try {
    if (fs.existsSync(vendorCjs)) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      pdfjsCache = require(vendorCjs);
      return pdfjsCache;
    }
  } catch { /* fall through */ }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    pdfjsCache = require("pdfjs-dist/legacy/build/pdf.js");
    return pdfjsCache;
  } catch {
    throw new ToolError("pdf engines are not available — vendor missing (.tools/pdf-engines) and node_modules wiped; restore with: npm install pdf-lib pdfjs-dist");
  }
}

/** Path jail: resolve `p` against the workspace and refuse anything that
 *  escapes it (same law as the file tools). Returns the absolute path. */
export function pdfPath(workspace: string, p: string, label = "path"): string {
  const raw = String(p ?? "").trim();
  if (!raw) throw new ToolError(`${label} cannot be empty`);
  const abs = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(workspace, raw);
  const root = path.resolve(workspace);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new ToolError(`${label} is outside the workspace: ${raw}`);
  }
  return abs;
}

/** WinAnsi (CP1252) sanitization for the standard fonts: everything the
 *  encoding cannot represent becomes '?' — the count is reported upstream
 *  so the model never silently loses content. */
export function sanitizeWinAnsi(text: string): { clean: string; replaced: number } {
  let replaced = 0;
  // WinAnsi 0x80-0x9F extras (€ ‚ ƒ „ … † ‡ ˆ ‰ Š ‹ Œ Ž ' ' " " • – — ˜ ™ š › œ ž Ÿ)
  const WINANSI_EXTRAS = new Set(
    [0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d,
      0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178],
  );
  const clean = Array.from(text)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (ch === "\n" || ch === "\t" || ch === "\r") return ch;
      if (code >= 32 && code <= 255) return ch; // Latin-1 window WinAnsi covers
      if (WINANSI_EXTRAS.has(code)) return ch;
      replaced++;
      return "?";
    })
    .join("");
  return { clean, replaced };
}

/** Word-wrap one paragraph into lines that fit `maxWidth` at `fontSize`. */
function wrap(text: string, font: { widthOfTextAtSize(t: string, s: number): number }, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const rawLine of text.split("\n")) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (!words.length) { lines.push(""); continue; }
    let cur = "";
    for (const w0 of words) {
      let w = w0;
      const cand = cur ? cur + " " + w : w;
      if (font.widthOfTextAtSize(cand, size) <= maxWidth) { cur = cand; continue; }
      if (cur) lines.push(cur);
      // a single word longer than the page: hard-split by characters
      while (font.widthOfTextAtSize(w, size) > maxWidth && w.length > 1) {
        let cut = w.length;
        while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > maxWidth) cut--;
        lines.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      cur = w;
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

export interface CreateResult {
  file: string;
  pages: number;
  replaced: number;
  bytes: number;
}

/** Create a text PDF: one paragraph per `pages` entry, word-wrapped. */
export async function createPdf(
  workspace: string,
  outPath: string,
  pages: string[],
  opts: { title?: string; author?: string; fontSize?: number },
): Promise<CreateResult> {
  const out = pdfPath(workspace, outPath, "out path");
  if (!pages.length || pages.every((p) => !p.trim())) {
    throw new ToolError('pdf_create needs at least one non-empty page of text — args: {"out":"report.pdf","pages":["paragraph text…"]}');
  }
  const doc = await pdfLib().PDFDocument.create();
  const font = await doc.embedFont(pdfLib().StandardFonts.Helvetica);
  const bold = await doc.embedFont(pdfLib().StandardFonts.HelveticaBold);
  const size = Math.min(28, Math.max(6, opts.fontSize ?? 11));
  const margin = 56;
  const width = 595.28, height = 841.89; // A4 portrait
  let replaced = 0;

  let first = true;
  for (const entry of pages) {
    const { clean, replaced: r } = sanitizeWinAnsi(entry);
    replaced += r;
    const page = doc.addPage([width, height]);
    let y = height - margin;
    if (first && opts.title) {
      const t = sanitizeWinAnsi(opts.title);
      replaced += t.replaced;
      page.drawText(t.clean, { x: margin, y: y - size, size: size + 4, font: bold, color: pdfLib().rgb(0.1, 0.1, 0.12) });
      y -= (size + 4) * 2;
      first = false;
    }
    for (const line of wrap(clean, font, size, width - margin * 2)) {
      if (y < margin) break; // one paragraph per page by design
      page.drawText(line, { x: margin, y, size, font, color: pdfLib().rgb(0.15, 0.15, 0.18) });
      y -= size * 1.5;
    }
  }
  doc.setTitle(opts.title ?? path.basename(out));
  doc.setAuthor(opts.author ?? "CanAgent");
  doc.setProducer("CanAgent pdf plugin (pdf-lib)");
  const bytes = await doc.save();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, bytes);
  return { file: out, pages: pages.length, replaced, bytes: bytes.length };
}

export interface PdfInfo {
  file: string;
  bytes: number;
  pageCount: number;
  title: string;
  author: string;
  creator: string;
  encrypted: boolean;
}

export async function infoPdf(workspace: string, p: string): Promise<PdfInfo> {
  const abs = pdfPath(workspace, p);
  if (!fs.existsSync(abs)) throw new ToolError(`File not found: ${p}`);
  const bytes = fs.readFileSync(abs);
  try {
    const doc = await pdfLib().PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    return {
      file: abs,
      bytes: bytes.length,
      pageCount: doc.getPageCount(),
      title: doc.getTitle() ?? "",
      author: doc.getAuthor() ?? "",
      creator: doc.getCreator() ?? "",
      encrypted: doc.isEncrypted,
    };
  } catch (e) {
    throw new ToolError(`not a readable PDF (${p}): ${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
}

/** Extract text (pdfjs legacy): pages [from..to] 1-based, joined with newlines. */
export async function extractText(workspace: string, p: string, from?: number, to?: number): Promise<{ file: string; pages: Array<{ page: number; text: string }> }> {
  const abs = pdfPath(workspace, p);
  if (!fs.existsSync(abs)) throw new ToolError(`File not found: ${p}`);
  const data = new Uint8Array(fs.readFileSync(abs));
  // standardFontDataUrl silences pdfjs's per-page fetch warnings when the
  // fonts ship with the installed package (node_modules present)
  let standardFontDataUrl: string | undefined;
  try {
    const candidates = [
      path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts"),
      path.join(VENDOR_ROOT, "pdfjs-dist", "standard_fonts"),
    ];
    for (const fontsDir of candidates) {
      if (fs.existsSync(fontsDir)) {
        const href = pathToFileURL(fontsDir).href;
        standardFontDataUrl = href.endsWith("/") ? href : href + "/";
        break;
      }
    }
  } catch { /* fonts not found — warnings stay, extraction still works */ }
  const mod = await pdfjs();
  const doc = await mod.getDocument({ data, isEvalSupported: false, useSystemFonts: false, standardFontDataUrl, verbosity: 0 }).promise;
  const total = doc.numPages;
  const start = Math.max(1, Math.min(total, from ?? 1));
  const end = Math.max(start, Math.min(total, to ?? total));
  const pages: Array<{ page: number; text: string }> = [];
  for (let n = start; n <= end; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    // items join with a space; explicit EOL items become real newlines
    let text = "";
    for (const item of content.items as Array<{ str?: string; hasEOL?: boolean }>) {
      if (typeof item.str !== "string") continue;
      text += item.str + (item.hasEOL ? "\n" : "");
    }
    pages.push({ page: n, text: text.replace(/[ \t]+\n/g, "\n").trim() });
    page.cleanup?.();
  }
  await doc.destroy();
  return { file: abs, pages };
}

export async function mergePdfs(workspace: string, outPath: string, inputs: string[]): Promise<CreateResult> {
  if (inputs.length < 2) throw new ToolError("pdf_merge needs at least 2 input files");
  const out = pdfPath(workspace, outPath, "out path");
  const merged = await pdfLib().PDFDocument.create();
  for (const input of inputs) {
    const abs = pdfPath(workspace, input, "input path");
    if (!fs.existsSync(abs)) throw new ToolError(`File not found: ${input}`);
    const src = await pdfLib().PDFDocument.load(fs.readFileSync(abs), { ignoreEncryption: true });
    const copied = await merged.copyPages(src, src.getPageIndices());
    copied.forEach((pg: any) => merged.addPage(pg));
  }
  merged.setProducer("CanAgent pdf plugin (pdf-lib)");
  const bytes = await merged.save();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, bytes);
  return { file: out, pages: merged.getPageCount(), replaced: 0, bytes: bytes.length };
}

/** Parse "1-3,5,7-8" (1-based, deduped, ordered as given). */
export function parseRanges(spec: string, total: number): number[] {
  const out: number[] = [];
  for (const part of String(spec).split(",")) {
    const seg = part.trim();
    if (!seg) continue;
    const m = /^(\d+)(?:-(\d+))?$/.exec(seg);
    if (!m) throw new ToolError(`bad page range "${seg}" — use "1-3,5" (1-based)`);
    const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
    if (a < 1 || b < a || b > total) throw new ToolError(`page range "${seg}" outside 1..${total}`);
    for (let n = a; n <= b; n++) if (!out.includes(n)) out.push(n);
  }
  if (!out.length) throw new ToolError(`empty page range "${spec}"`);
  return out;
}

export async function splitPdf(workspace: string, p: string, rangesSpec: string, outDir?: string): Promise<{ files: Array<{ file: string; pages: number[] }> }> {
  const abs = pdfPath(workspace, p);
  if (!fs.existsSync(abs)) throw new ToolError(`File not found: ${p}`);
  const src = await pdfLib().PDFDocument.load(fs.readFileSync(abs), { ignoreEncryption: true });
  const total = src.getPageCount();
  const ranges = parseRanges(rangesSpec, total);
  const dir = outDir ? pdfPath(workspace, outDir, "out dir") : path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(abs).replace(/\.pdf$/i, "");
  const files: Array<{ file: string; pages: number[] }> = [];
  for (const n of ranges) {
    const single = await pdfLib().PDFDocument.create();
    const [pg] = await single.copyPages(src, [n - 1]);
    single.addPage(pg);
    const out = path.join(dir, `${base}_p${n}.pdf`);
    fs.writeFileSync(out, await single.save());
    files.push({ file: out, pages: [n] });
  }
  return { files };
}
