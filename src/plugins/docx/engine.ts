/* ── NATIVE DOCUMENTS PLUGIN — engine layer ────────────────────────────
 * Real .docx create/extract on top of two permissive engines, vendored in
 * .tools/office-engines/node_modules/ (the wipe-proof vault):
 *   - docx 9.5.1 (MIT) — document creation (full Unicode incl. Arabic —
 *     the OOXML text is XML, no WinAnsi-style encoding ceiling)
 *   - mammoth 1.9.0 (BSD-2-Clause) — raw text extraction from existing files
 * Path jail reused from the pdf engine. Editing existing documents in place
 * is deliberately NOT offered (the round-trip rewrite risk documented in the
 * skill) — create-new + read-existing only. */

import path from "node:path";
import { ToolError } from "../../types";
import { pdfPath } from "../pdf/engine";

const VENDOR_ROOT = path.resolve(__dirname, "..", "..", "..", ".tools", "office-engines", "node_modules");
let docxCache: any = null;
function docxLib(): any {
  if (docxCache) return docxCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    docxCache = require(path.join(VENDOR_ROOT, "docx"));
    return docxCache;
  } catch {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      docxCache = require("docx");
      return docxCache;
    } catch {
      throw new ToolError("document engines are not available — vendor missing (.tools/office-engines) and node_modules wiped; restore with: npm install docx mammoth");
    }
  }
}
let mammothCache: any = null;
function mammoth(): any {
  if (mammothCache) return mammothCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    mammothCache = require(path.join(VENDOR_ROOT, "mammoth"));
    return mammothCache;
  } catch {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      mammothCache = require("mammoth");
      return mammothCache;
    } catch {
      throw new ToolError("document engines are not available — vendor missing (.tools/office-engines) and node_modules wiped; restore with: npm install docx mammoth");
    }
  }
}

export interface DocxCreateResult {
  file: string;
  paragraphs: number;
  bytes: number;
}

/** Create a .docx: optional TITLE heading + paragraphs (full Unicode). */
export async function createDocx(
  workspace: string,
  outPath: string,
  paragraphs: string[],
  opts: { title?: string; author?: string },
): Promise<DocxCreateResult> {
  const out = pdfPath(workspace, outPath, "out path");
  if (!paragraphs.length || paragraphs.every((p) => !p.trim())) {
    throw new ToolError("docx_create needs at least one non-empty paragraph");
  }
  const { Document, Packer, Paragraph: P, TextRun, HeadingLevel } = docxLib();
  const children: any[] = [];
  if (opts.title) {
    children.push(new P({ text: opts.title, heading: HeadingLevel.HEADING_1 }));
  }
  for (const text of paragraphs) {
    children.push(new P({ children: [new TextRun(text)], spacing: { after: 200 } }));
  }
  const doc = new Document({
    creator: opts.author ?? "CanAgent",
    title: opts.title ?? path.basename(out),
    sections: [{ children }],
  });
  const buffer = await Packer.toBuffer(doc);
  fsWrite(out, buffer);
  return { file: out, paragraphs: paragraphs.length, bytes: buffer.length };
}

function fsWrite(out: string, data: Buffer): void {
  const fs = require("node:fs") as typeof import("node:fs");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, data);
}

/** Extract raw text from an existing .docx (mammoth). */
export async function extractDocxText(workspace: string, p: string): Promise<{ file: string; text: string; paragraphs: number }> {
  const abs = pdfPath(workspace, p);
  const r = await mammoth().extractRawText({ path: abs });
  const text = String(r?.value ?? "").trim();
  const paragraphs = text ? text.split(/\n+/).filter((l: string) => l.trim()).length : 0;
  return { file: abs, text, paragraphs };
}
