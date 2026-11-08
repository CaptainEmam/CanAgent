/* ── NATIVE PRESENTATIONS PLUGIN — engine layer ────────────────────────
 * Real .pptx creation on top of pptxgenjs 3.12.0 (MIT), vendored in
 * .tools/office-engines/node_modules/ (the wipe-proof vault). Full Unicode
 * (the OOXML text is XML — Arabic works natively). Reading/rasterizing
 * existing decks is deliberately out of scope (no parser/canvas here) —
 * the skill's soffice-render path stays the visual-QA fallback. */

import path from "node:path";
import { ToolError } from "../../types";
import { pdfPath } from "../pdf/engine";

const VENDOR_ROOT = path.resolve(__dirname, "..", "..", "..", ".tools", "office-engines", "node_modules");
let pptxCache: any = null;
function pptxLib(): any {
  if (pptxCache) return pptxCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    pptxCache = require(path.join(VENDOR_ROOT, "pptxgenjs"));
    return pptxCache;
  } catch {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      pptxCache = require("pptxgenjs");
      return pptxCache;
    } catch {
      throw new ToolError("presentation engines are not available — vendor missing (.tools/office-engines) and node_modules wiped; restore with: npm install pptxgenjs");
    }
  }
}

export interface SlideSpec {
  title?: string;
  bullets?: string[];
  notes?: string;
}

export interface PptxCreateResult {
  file: string;
  slides: number;
  bytes: number;
}

/** Create a 16:9 deck: one slide per entry — bold title + bullet list + notes. */
export async function createPptx(
  workspace: string,
  outPath: string,
  slides: SlideSpec[],
  opts: { author?: string; title?: string },
): Promise<PptxCreateResult> {
  const out = pdfPath(workspace, outPath, "out path");
  const valid = slides.filter((s) => (s.title && s.title.trim()) || (s.bullets && s.bullets.some((b) => String(b).trim())));
  if (!valid.length) {
    throw new ToolError("pptx_create needs at least one slide with a title or bullets");
  }
  const PptxGen = pptxLib();
  const deck = new PptxGen();
  deck.layout = "LAYOUT_16x9";
  if (opts.author) deck.author = opts.author;
  if (opts.title) deck.title = opts.title;

  for (const spec of valid) {
    const slide = deck.addSlide();
    const title = String(spec.title ?? "").trim();
    if (title) {
      slide.addText(title, { x: 0.6, y: 0.4, w: 8.6, h: 1.0, fontSize: 28, bold: true, color: "1A1A22" });
    }
    const bullets = (spec.bullets ?? []).map((b) => String(b ?? "").trim()).filter(Boolean);
    if (bullets.length) {
      slide.addText(bullets.map((b) => ({ text: b, options: { bullet: true, breakLine: true } })), {
        x: 0.9, y: title ? 1.6 : 0.8, w: 8.2, h: 4.2, fontSize: 18, color: "2A2A32", lineSpacingMultiple: 1.3,
      });
    }
    if (spec.notes && spec.notes.trim()) slide.addNotes(spec.notes.trim());
  }

  await deck.writeFile({ fileName: out });
  const bytes = (require("node:fs") as typeof import("node:fs")).statSync(out).size;
  return { file: out, slides: valid.length, bytes };
}
