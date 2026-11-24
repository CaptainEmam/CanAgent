/* ── NATIVE PRESENTATIONS PLUGIN — the pptx_create tool ────────────────
 * Registered by PluginHost as the built-in "presentations" plugin (subject
 * to plugins.allow). One focused creation tool (16:9 deck, title + bullets
 * + speaker notes per slide, full Unicode). Rasterizing/reading existing
 * decks stays with the skill's soffice fallback — stated honestly. */

import type { Tool, ToolResult } from "../../types";
import { createPptx, type SlideSpec } from "./engine";

export interface PptxToolOpts {
  workspace: () => string;
}

const str = (v: unknown): string => String(v ?? "").trim();

function slidesOf(v: unknown): SlideSpec[] {
  let raw: unknown = v;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try { raw = JSON.parse(trimmed); } catch { /* fall through to error below */ }
    }
  }
  if (!Array.isArray(raw)) throw new Error("slides must be an array of {title?, bullets?, notes?}");
  return raw.map((s) => {
    const o = (s ?? {}) as Record<string, unknown>;
    let bullets: unknown = o.bullets;
    if (typeof bullets === "string" && bullets.trim().startsWith("[")) {
      try {
        const parsed = JSON.parse(bullets.trim());
        if (Array.isArray(parsed)) bullets = parsed;
      } catch { /* ignore */ }
    }
    return {
      title: typeof o.title === "string" ? o.title : undefined,
      bullets: Array.isArray(bullets) ? bullets.map((b) => String(b ?? "")) : undefined,
      notes: typeof o.notes === "string" ? o.notes : undefined,
    };
  });
}

export function makePptxTools(opts: PptxToolOpts): Tool[] {
  return [
    {
      spec: {
        name: "pptx_create",
        description:
          "[presentations plugin] Create a 16:9 .pptx deck — one slide per entry: bold title + bullet list + speaker " +
          "notes. Full Unicode (Arabic works). args: out, slides (array of {title?, bullets?, notes?}), title?, author?. " +
          "No reader/rasterizer built in — verify visually via the skill's soffice path if needed.",
        parameters: {
          out: "output .pptx path inside the workspace (required)",
          slides: 'array of {"title":"…","bullets":["…"],"notes":"…"} — at least one slide (required)',
          title: "deck metadata title (optional)",
          author: "metadata author (optional)",
        },
        needsPermission: "write",
      },
      run: async (args): Promise<ToolResult> => {
        const out = str(args.out);
        if (!out) return { output: 'ERROR: pptx_create needs {"out":"deck.pptx","slides":[{"title":"…","bullets":["…"]}]}' };
        let slides: SlideSpec[];
        try {
          slides = slidesOf(args.slides);
        } catch (e) {
          return { output: `ERROR: ${String((e as Error).message ?? e)}` };
        }
        const r = await createPptx(ws(), out, slides, {
          title: str(args.title) || undefined,
          author: str(args.author) || undefined,
        });
        return { output: `created ${r.file} (${r.slides} slide(s), ${r.bytes} bytes)` };
      },
    },
  ];

  function ws(): string { return opts.workspace(); }
}
