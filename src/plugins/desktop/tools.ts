/* ── NATIVE COMPUTER PLUGIN — the computer_* tool family ───────────────
 * Registered by PluginHost as the built-in "computer" plugin (subject to
 * plugins.allow). Observation channels (screenshot + UIA tree) are ungated;
 * every MUTATING action (click/type/key/scroll) goes through the
 * "computer" permission gate. Windows-only — other platforms get an honest
 * error. The UIA tree gives coordinates, so vision-less local models can
 * act too: tree → pick element rect → click its center. */

import fs from "node:fs";
import path from "node:path";
import type { Tool, ToolContext, ToolResult } from "../../types";
import { isShellFocus, psClick, psFocusedWindow, psKey, psScreenshot, psScroll, psTree, psType, resolveChord } from "./ps";

export interface ComputerToolOpts {
  workspace: () => string;
}

function winOnly(): ToolResult | null {
  if (process.platform === "win32") return null;
  return { output: "ERROR: desktop control is Windows-only (this runtime is " + process.platform + ")" };
}

function savePng(dir: string, prefix: string, buf: Buffer): { file: string; width: number; height: number } {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${prefix}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
  fs.writeFileSync(file, buf);
  return { file, width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** F14: the SHELL-FOCUS GATE — real keystrokes into a focused terminal ARE
 *  command execution on the user's machine. When the focused window is a
 *  shell/terminal/Run dialog, the action asks through the SAME approval UI
 *  (regardless of permissions.computer) with the window title visible, and
 *  the focus is RE-VERIFIED immediately before the action: an approval takes
 *  seconds and the user may have switched windows in between. Returns an
 *  error output when refused / when the focus moved after approval. */
async function shellFocusGate(ctx: ToolContext | undefined, what: string): Promise<ToolResult | null> {
  let focus: { process: string; title: string };
  try {
    focus = await psFocusedWindow();
  } catch {
    return null; // observation failed → the config permission gate alone stands
  }
  if (!isShellFocus(focus.process, focus.title)) return null;
  const ok = ctx?.requestApproval
    ? await ctx.requestApproval(
        `the FOCUSED window is a SHELL — "${focus.title.slice(0, 80)}" (${focus.process}) — typed text becomes EXECUTED commands. Confirm ${what} into it`,
      )
    : false;
  if (!ok) {
    return {
      output:
        `ERROR: refused — the focused window is a shell ("${focus.title.slice(0, 80)}" / ${focus.process}) and ${what} was not approved. ` +
        `Click the intended application first (computer_click), then re-issue.`,
    };
  }
  try {
    const now = await psFocusedWindow();
    if (!isShellFocus(now.process, now.title)) {
      return {
        output: `ERROR: focus changed after approval — the SHELL is no longer focused (now "${now.title.slice(0, 80)}"). Re-issue ${what}; the keystrokes would land in the wrong application.`,
      };
    }
  } catch { /* unverifiable re-check → proceed with the approved action */ }
  return null;
}

export function makeComputerTools(opts: ComputerToolOpts): Tool[] {
  const shotsDir = () => path.join(opts.workspace(), ".canagent", "screenshots");
  const tools: Tool[] = [];

  tools.push({
    spec: {
      name: "computer_screenshot",
      description:
        "[computer plugin] Capture the FULL screen (all monitors' virtual bounds) as a PNG under .canagent/screenshots/ — " +
        "returns the file path and dimensions. Visual evidence; the text observation channel is computer_tree.",
      parameters: {},
    },
    run: async (): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const dir = shotsDir();
      fs.mkdirSync(dir, { recursive: true });
      const out = path.join(dir, `computer-tmp-${Date.now()}.png`);
      const dims = await psScreenshot(out);
      // deterministic name now that we know it succeeded
      const final = path.join(dir, `computer-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
      fs.renameSync(out, final);
      return { output: `screenshot saved: ${final} (${dims.width}x${dims.height}px)` };
    },
  });

  tools.push({
    spec: {
      name: "computer_tree",
      description:
        "[computer plugin] Read the OPEN WINDOWS as a text tree via UI Automation: element types, names and REAL screen " +
        "rectangles (x,y w×h). Pick an element and use its rect center as computer_click coordinates — no vision needed.",
      parameters: {},
    },
    run: async (): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const text = await psTree(120);
      return { output: text, truncated: text.length >= 9000 };
    },
  });

  tools.push({
    spec: {
      name: "computer_click",
      description:
        "[computer plugin] Click at real screen coordinates (from computer_tree rectangles or computer_screenshot). " +
        "This moves the actual mouse — re-read computer_tree after acting.",
      parameters: {
        x: "screen X (required)",
        y: "screen Y (required)",
        button: "left | right | middle (optional, default left)",
        double: "true for a double-click (optional)",
      },
      needsPermission: "computer",
    },
    run: async (args): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { output: "ERROR: computer_click needs {\"x\":…,\"y\":…} — get coordinates from computer_tree." };
      }
      const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
      await psClick(x, y, button, args.double === true);
      return { output: `clicked ${button}${args.double ? " ×2" : ""} at (${Math.round(x)},${Math.round(y)}) — computer_tree to observe.` };
    },
  });

  tools.push({
    spec: {
      name: "computer_type",
      description:
        "[computer plugin] Type text into the FOCUSED window via real keyboard events (full Unicode — Arabic works). " +
        "Click the target field first (computer_click), then type.",
      parameters: { text: "text to type (required)" },
      needsPermission: "computer",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const text = String(args.text ?? "");
      if (!text) return { output: "ERROR: computer_type needs {\"text\":\"…\"}" };
      // F14: typed text into a focused shell = executed commands
      const gate = await shellFocusGate(ctx, `typing ${text.length} chars`);
      if (gate) return gate;
      await psType(text);
      return { output: `typed ${text.length} chars.` };
    },
  });

  tools.push({
    spec: {
      name: "computer_key",
      description:
        "[computer plugin] Press a key or chord in the focused window: Enter, Tab, Esc, Backspace, Delete, arrows, " +
        "Home/End/PageUp/PageDown, F1-F12, or chords like ctrl+s, ctrl+shift+esc, alt+F4.",
      parameters: { key: "key or + chord, e.g. \"Enter\" or \"ctrl+s\" (required)" },
      needsPermission: "computer",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const chord = String(args.key ?? "").trim();
      if (!chord) return { output: "ERROR: computer_key needs {\"key\":\"Enter\"}" };
      // F14: Enter in a focused shell/Run dialog EXECUTES the pending line
      if (/\benter\b/i.test(chord)) {
        const gate = await shellFocusGate(ctx, `pressing ${chord}`);
        if (gate) return gate;
      }
      const { vk, ctrl, alt, shift } = resolveChord(chord);
      await psKey(vk, ctrl, alt, shift);
      return { output: `pressed ${chord}.` };
    },
  });

  tools.push({
    spec: {
      name: "computer_scroll",
      description: "[computer plugin] Scroll the window under the given coordinates: direction up|down by wheel notches (120px each).",
      parameters: {
        x: "screen X (required)",
        y: "screen Y (required)",
        direction: "up or down (required)",
        amount: "wheel notches (optional, default 5)",
      },
      needsPermission: "computer",
    },
    run: async (args): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { output: "ERROR: computer_scroll needs {\"x\":…,\"y\":…,\"direction\":\"down\"}" };
      }
      const direction = args.direction === "up" ? "up" : "down";
      const amount = Math.max(1, Math.min(30, Number(args.amount) || 5));
      await psScroll(x, y, direction, amount);
      return { output: `scrolled ${direction} ${amount} notches at (${Math.round(x)},${Math.round(y)}).` };
    },
  });

  return tools;
}
