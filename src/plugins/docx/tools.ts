/* ── NATIVE DOCUMENTS PLUGIN — the docx_* tool family ──────────────────
 * Registered by PluginHost as the built-in "documents" plugin (subject to
 * plugins.allow). docx_create rides the "write" permission gate; reading is
 * ungated; paths jailed to the workspace. Engines: docx (MIT) +
 * mammoth (BSD-2-Clause), vendored. Full Unicode — Arabic verified. */

import type { Tool, ToolResult } from "../../types";
import { createDocx, extractDocxText } from "./engine";

export interface DocxToolOpts {
  workspace: () => string;
}

const str = (v: unknown): string => String(v ?? "").trim();
const list = (v: unknown): string[] => {
  let raw: unknown = v;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) raw = parsed;
      } catch { /* fall through to plain-text split below */ }
    }
    if (typeof raw === "string") {
      return trimmed.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
    }
  }
  return Array.isArray(raw) ? raw.map((x) => String(x ?? "")).filter((x) => x.trim()) : [];
};

export function makeDocxTools(opts: DocxToolOpts): Tool[] {
  const tools: Tool[] = [];
  const ws = () => opts.workspace();

  tools.push({
    spec: {
      name: "docx_create",
      description:
        "[documents plugin] Create a .docx from text — full Unicode (Arabic works natively). " +
        "args: out, paragraphs (array of strings), title? (H1 heading), author?.",
      parameters: {
        out: "output .docx path inside the workspace (required)",
        paragraphs: "array of paragraph strings (required)",
        title: "document title — rendered as a Heading 1 (optional)",
        author: "metadata author (optional)",
      },
      needsPermission: "write",
    },
    run: async (args): Promise<ToolResult> => {
      const out = str(args.out);
      const paragraphs = list(args.paragraphs);
      if (!out) return { output: 'ERROR: docx_create needs {"out":"doc.docx","paragraphs":["text…"]}' };
      const r = await createDocx(ws(), out, paragraphs, {
        title: str(args.title) || undefined,
        author: str(args.author) || undefined,
      });
      return { output: `created ${r.file} (${r.paragraphs} paragraph(s), ${r.bytes} bytes)` };
    },
  });

  tools.push({
    spec: {
      name: "docx_extract_text",
      description:
        "[documents plugin] Extract the raw text of an existing .docx (mammoth). Best for reading back what you " +
        "created or pulling a document's content into the conversation. args: path.",
      parameters: { path: "docx path inside the workspace (required)" },
    },
    run: async (args): Promise<ToolResult> => {
      const p = str(args.path);
      if (!p) return { output: 'ERROR: docx_extract_text needs {"path":"doc.docx"}' };
      const r = await extractDocxText(ws(), p);
      let text = r.text || "(empty document)";
      if (text.length > 40_000) text = text.slice(0, 40_000) + "\n…[truncated]";
      return { output: `${r.file}\nparagraphs: ${r.paragraphs}\n\n${text}` };
    },
  });

  return tools;
}
