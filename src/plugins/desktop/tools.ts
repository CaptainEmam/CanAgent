/* ── NATIVE COMPUTER PLUGIN — the computer_* tool family ───────────────
 * Registered by PluginHost as the built-in "computer" plugin (subject to
 * plugins.allow). Observation channels (screenshot + UIA tree) are ungated;
 * every MUTATING action (click/type/key/scroll) goes through the
 * "computer" permission gate. Windows-only — other platforms get an honest
 * error. The UIA tree gives coordinates, so vision-less local models can
 * act too: tree → pick element rect → click its center. */

import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Tool, ToolContext, ToolResult } from "../../types";
import { ToolError } from "../../types";
import { detectPython } from "../../pythonenv";
import { classifyBashCommand } from "../../tools/bashguard";
import { buildBashEnv } from "../../tools/index";
import { ensureHiddenDirSync } from "../../util/hiddenDir";
import {
  isShellFocus,
  psClick,
  psFindWindow,
  psFocusedWindow,
  psFocusWindow,
  psKey,
  psOcrRegion,
  psScreenshot,
  psScroll,
  psTreeDetailed,
  psType,
  resolveChord,
  type FocusedWindow,
  type UiRefEntry,
} from "./ps";

export interface ComputerToolOpts {
  workspace: () => string;
}

export interface WindowRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LaunchedGuiApp {
  pid: number;
  guiPid?: number;
  command: string;
  logPath: string;
  startedAt: number;
  rect?: WindowRect;
  exited?: boolean;
  exitCode?: number | null;
}

/** Last computer_tree clickable refs (UIA + OCR) — mirrors browser_snapshot refs. */
let uiRefs = new Map<number, UiRefEntry>();

/** Agent-launched GUI apps tracked for log reading, safe close, and automatic
 *  end-of-turn / process-exit teardown (never touches unrelated user windows). */
const launchedApps = new Map<number, LaunchedGuiApp>();

/** Package 9 (App-Scoped GUI Sandbox): chords that can switch windows, open OS
 *  menus/dialogs, or terminate arbitrary apps are NEVER auto-approved. */
export function isSystemEscapeChord(chord: string): boolean {
  const parts = String(chord || "")
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return true;
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  if (mods.has("win") || mods.has("meta") || key === "win" || key === "meta") return true;
  const hasAlt = mods.has("alt");
  const hasCtrl = mods.has("ctrl") || mods.has("control");
  if (hasAlt && (key === "tab" || key === "esc" || key === "escape" || key === "f4" || key === "space")) return true;
  if (hasCtrl && (key === "esc" || key === "escape")) return true;
  if (hasCtrl && hasAlt && (key === "del" || key === "delete")) return true;
  return false;
}

/** Bounding-box check (inclusive) for raw screen-coordinate mouse/scroll containment. */
export function isPointInRect(x: number, y: number, rect?: WindowRect | null): boolean {
  if (!rect || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (rect.w <= 0 || rect.h <= 0) return false;
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

function activeLaunchedList(override?: Iterable<LaunchedGuiApp>): LaunchedGuiApp[] {
  const seen = new Set<LaunchedGuiApp>();
  const out: LaunchedGuiApp[] = [];
  for (const app of override ?? launchedApps.values()) {
    if (!app || app.exited || seen.has(app)) continue;
    seen.add(app);
    out.push(app);
  }
  return out;
}

function findActiveAppByPid(pid: number | undefined, apps: LaunchedGuiApp[]): LaunchedGuiApp | undefined {
  if (!pid || !Number.isFinite(pid) || pid <= 0) return undefined;
  return apps.find((a) => a.pid === pid || a.guiPid === pid);
}

/** Package 9 (App-Scoped GUI Sandbox Approval):
 *  When `permissions.computer === "ask"`, the user approves launching a GUI app
 *  ONCE via `computer_window {action:"launch"}`. Subsequent testing interactions
 *  STRICTLY CONTAINED inside that launched app's window are auto-approved without
 *  approval spam, while ANY external window, out-of-bounds coordinate, shell focus,
 *  or system-escape hotkey immediately falls back to explicit user approval. */
export async function canAutoApproveComputerAction(
  call: { name: string; args: Record<string, unknown> },
  opts?: {
    focused?: FocusedWindow | null;
    getFocused?: () => Promise<FocusedWindow | null>;
    launched?: Iterable<LaunchedGuiApp>;
    refs?: Map<number, UiRefEntry>;
  },
): Promise<{ allowed: boolean; reason: string }> {
  const name = String(call.name || "");
  const args = call.args || {};

  // 1) Read-only log inspection never touches any desktop window or OS input
  if (name === "computer_window") {
    const action = String(args.action ?? "").trim().toLowerCase();
    if (action === "log") {
      return { allowed: true, reason: "read-only GUI log inspection" };
    }
    if (action === "launch") {
      return { allowed: false, reason: "launching a GUI process always requires explicit user approval" };
    }
    const active = activeLaunchedList(opts?.launched);
    if (active.length === 0) {
      return { allowed: false, reason: "no approved agent-launched GUI app is currently running" };
    }
    const pid = args.pid !== undefined && Number.isFinite(Number(args.pid)) ? Math.trunc(Number(args.pid)) : undefined;
    if (action === "close") {
      if (pid === undefined) {
        return { allowed: true, reason: "closing only agent-launched GUI app(s)" };
      }
      return findActiveAppByPid(pid, active)
        ? { allowed: true, reason: `closing agent-launched GUI app pid=${pid}` }
        : { allowed: false, reason: `PID ${pid} is an external process (not launched by CanAgent)` };
    }
    if (action === "focus") {
      return pid !== undefined && findActiveAppByPid(pid, active)
        ? { allowed: true, reason: `focusing agent-launched GUI app pid=${pid}` }
        : { allowed: false, reason: "focusing external/title-matched windows requires explicit approval" };
    }
    return { allowed: false, reason: `unrecognized computer_window action "${action}"` };
  }

  const active = activeLaunchedList(opts?.launched);
  if (active.length === 0) {
    return { allowed: false, reason: "no approved agent-launched GUI app is currently running" };
  }

  const readFocused = async (): Promise<FocusedWindow | null> => {
    if (opts && "focused" in opts) return opts.focused ?? null;
    if (opts?.getFocused) return await opts.getFocused().catch(() => null);
    if (process.platform !== "win32") return null;
    return await psFocusedWindow().catch(() => null);
  };

  const refs = opts?.refs ?? uiRefs;

  // 2) computer_click: ref-owned by an active launched PID (inside bounds if known),
  //    OR raw (x,y) inside a focused active launched app's bounding rect.
  if (name === "computer_click") {
    if (args.ref !== undefined && args.ref !== null && String(args.ref).trim() !== "") {
      const refNum = Number(args.ref);
      const hit = Number.isInteger(refNum) ? refs.get(refNum) : undefined;
      if (!hit || !hit.pid) {
        return { allowed: false, reason: "click ref does not map to a known launched app PID" };
      }
      const owner = findActiveAppByPid(hit.pid, active);
      if (!owner) {
        return { allowed: false, reason: `click ref belongs to external PID ${hit.pid}` };
      }
      if (owner.rect && !isPointInRect(hit.x, hit.y, owner.rect)) {
        return { allowed: false, reason: "click ref coordinates fall outside the launched app window bounds" };
      }
      return { allowed: true, reason: `click ref inside approved launched app pid=${hit.pid}` };
    }
    const x = Number(args.x);
    const y = Number(args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { allowed: false, reason: "missing click coordinates" };
    }
    const focused = await readFocused();
    if (!focused || isShellFocus(focused.process, focused.title)) {
      return { allowed: false, reason: "focused window is unknown or a shell" };
    }
    const owner = findActiveAppByPid(focused.pid, active);
    if (!owner || !owner.rect || !isPointInRect(x, y, owner.rect)) {
      return { allowed: false, reason: "raw click coordinates fall outside the focused launched app window" };
    }
    return { allowed: true, reason: `raw click inside focused launched app pid=${focused.pid}` };
  }

  // 3) computer_scroll: strictly inside focused active launched app's bounding rect
  if (name === "computer_scroll") {
    const x = Number(args.x);
    const y = Number(args.y);
    const focused = await readFocused();
    if (!focused || isShellFocus(focused.process, focused.title)) {
      return { allowed: false, reason: "focused window is unknown or a shell" };
    }
    const owner = findActiveAppByPid(focused.pid, active);
    if (!owner || !owner.rect || !isPointInRect(x, y, owner.rect)) {
      return { allowed: false, reason: "scroll coordinates fall outside the focused launched app window" };
    }
    return { allowed: true, reason: `scroll inside focused launched app pid=${focused.pid}` };
  }

  // 4) computer_type: focused window MUST be an active launched app and NEVER a shell
  if (name === "computer_type") {
    const focused = await readFocused();
    if (!focused || isShellFocus(focused.process, focused.title)) {
      return { allowed: false, reason: "focused window is unknown or a shell" };
    }
    if (!findActiveAppByPid(focused.pid, active)) {
      return { allowed: false, reason: `focused window PID ${focused.pid ?? "?"} is not an approved launched app` };
    }
    return { allowed: true, reason: `typing into focused launched app pid=${focused.pid}` };
  }

  // 5) computer_key: never allow OS/window-manager escape chords; focused window MUST be approved app
  if (name === "computer_key") {
    const chord = String(args.key ?? "").trim();
    if (!chord || isSystemEscapeChord(chord)) {
      return { allowed: false, reason: `system/escape key chord "${chord}" requires explicit approval` };
    }
    const focused = await readFocused();
    if (!focused || isShellFocus(focused.process, focused.title)) {
      return { allowed: false, reason: "focused window is unknown or a shell" };
    }
    if (!findActiveAppByPid(focused.pid, active)) {
      return { allowed: false, reason: `focused window PID ${focused.pid ?? "?"} is not an approved launched app` };
    }
    return { allowed: true, reason: `key "${chord}" inside focused launched app pid=${focused.pid}` };
  }

  return { allowed: false, reason: `unhandled computer tool "${name}"` };
}

function readLogTail(logPath: string, maxLines = 60): string {
  try {
    if (!fs.existsSync(logPath)) return "(log file not created yet)";
    const raw = fs.readFileSync(logPath, "utf8").trimEnd();
    if (!raw) return "(log empty — 0 errors/output so far)";
    const lines = raw.split(/\r?\n/);
    const tail = lines.slice(-Math.max(5, Math.min(200, maxLines))).join("\n");
    return tail.slice(-8000);
  } catch (err) {
    return `(could not read log: ${err instanceof Error ? err.message : String(err)})`;
  }
}

function killPidTreeAsync(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }, () => resolve());
    } else {
      try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
      resolve();
    }
  });
}

/** End-of-turn teardown for agent-launched GUI apps (called by Agent.runTeardown). */
export async function teardownLaunchedGuiApps(): Promise<string> {
  if (launchedApps.size === 0) return "";
  const entries = [...launchedApps.values()];
  launchedApps.clear();
  const stopped: string[] = [];
  for (const app of entries) {
    if (app.exited) continue;
    const pids = new Set<number>([app.pid]);
    if (app.guiPid && app.guiPid !== app.pid) pids.add(app.guiPid);
    for (const p of pids) await killPidTreeAsync(p);
    stopped.push(`PID ${app.guiPid ?? app.pid}`);
  }
  if (!stopped.length) return "";
  return `🧹 teardown: closed leftover GUI app(s) launched this turn: ${stopped.join(", ")}`;
}

/** Sync process-exit hook (called by PluginHost exit handler). */
export function shutdownDesktopApps(): void {
  if (launchedApps.size === 0) return;
  const entries = [...launchedApps.values()];
  launchedApps.clear();
  for (const app of entries) {
    if (app.exited) continue;
    const pids = new Set<number>([app.pid]);
    if (app.guiPid && app.guiPid !== app.pid) pids.add(app.guiPid);
    for (const p of pids) {
      try {
        if (process.platform === "win32") {
          execFileSync("taskkill", ["/pid", String(p), "/T", "/F"], { windowsHide: true, timeout: 4000 });
        } else {
          process.kill(-p, "SIGKILL");
        }
      } catch { /* best-effort exit cleanup */ }
    }
  }
}

function winOnly(): ToolResult | null {
  if (process.platform === "win32") return null;
  return { output: "ERROR: desktop control is Windows-only (this runtime is " + process.platform + ")" };
}

function savePng(dir: string, prefix: string, buf: Buffer): { file: string; width: number; height: number } {
  ensureHiddenDirSync(dir);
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
      ensureHiddenDirSync(dir);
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
        "[computer plugin] Read OPEN WINDOWS as a UI Automation text tree with clickable [ref=N] markers and physical " +
        "screen rectangles (x,y w×h). Pass pid or title to inspect ONE window deeply (depth=8); if a targeted window " +
        "has sparse custom-rendered controls (e.g. Tkinter/CustomTkinter/Pygame/Canvas) or ocr=true, native Windows OCR " +
        "automatically extracts visible text lines with clickable [ref=N] coordinates.",
      parameters: {
        pid: "target window PID to inspect deeply (optional)",
        title: "target window title substring to inspect deeply (optional)",
        depth: "max UIA tree depth (optional, default 8 when targeted, 3 full-screen)",
        ocr: "true to force native Windows OCR text+coordinates on the target/screen (optional)",
      },
    },
    run: async (args): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const pid = args.pid !== undefined && Number.isFinite(Number(args.pid)) ? Math.trunc(Number(args.pid)) : undefined;
      const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
      const depth = args.depth !== undefined && Number.isFinite(Number(args.depth)) ? Math.trunc(Number(args.depth)) : undefined;
      const res = await psTreeDetailed({ pid, title, depth });
      const nextRefs = new Map<number, UiRefEntry>();
      for (const r of res.refs) nextRefs.set(r.ref, r);

      let out = res.text;
      const targeted = pid !== undefined || Boolean(title);
      if (res.matchedWindow && res.matchedWindow.pid > 0) {
        const tracked = launchedApps.get(res.matchedWindow.pid);
        if (tracked && !tracked.exited) {
          tracked.rect = {
            x: res.matchedWindow.x,
            y: res.matchedWindow.y,
            w: res.matchedWindow.w,
            h: res.matchedWindow.h,
          };
        }
      }
      const wantOcr = args.ocr === true || (targeted && Boolean(res.matchedWindow) && res.namedControls <= 2);
      if (wantOcr && res.matchedWindow) {
        try {
          // Package 8 (Session 3 RCA): bring the targeted window to foreground
          // before capturing its screen rectangle for OCR so CanAgent (or another
          // top-level window) never occludes the app and leaks its own UI text.
          if (targeted && res.matchedWindow.pid > 0) {
            await psFocusWindow({ pid: res.matchedWindow.pid }).catch(() => null);
            await new Promise((r) => setTimeout(r, 120));
          }
          const startRef = res.refs.length + 1;
          const ocrRefs = await psOcrRegion(
            res.matchedWindow.x,
            res.matchedWindow.y,
            res.matchedWindow.w,
            res.matchedWindow.h,
            startRef,
            res.matchedWindow.pid,
          );
          for (const r of ocrRefs) nextRefs.set(r.ref, r);
          if (ocrRefs.length > 0) {
            const lines = ocrRefs.map(
              (r) => `  [ref=${r.ref}] "${r.name.slice(0, 80)}" center=(${r.x},${r.y}) (${r.w}x${r.h})`,
            );
            out += `\n\n[OCR TEXT — ${ocrRefs.length} line(s), clickable via computer_click {"ref":N}]\n` + lines.join("\n");
          } else {
            out += "\n\n[OCR TEXT] (no text recognized in target window region)";
          }
        } catch (err) {
          out += `\n\n[OCR TEXT] (unavailable: ${err instanceof Error ? err.message.slice(0, 120) : String(err)})`;
        }
      }
      uiRefs = nextRefs;
      return { output: out, truncated: out.length >= 9000 };
    },
  });

  tools.push({
    spec: {
      name: "computer_click",
      description:
        "[computer plugin] Click an element by [ref=N] from the last computer_tree (UIA or OCR) OR at physical screen " +
        "coordinates (x, y). Re-read computer_tree after acting to observe UI state changes.",
      parameters: {
        ref: "the [ref=N] number from the last computer_tree (optional — preferred over raw x/y)",
        x: "screen X (optional if ref is given)",
        y: "screen Y (optional if ref is given)",
        button: "left | right | middle (optional, default left)",
        double: "true for a double-click (optional)",
      },
      needsPermission: "computer",
    },
    run: async (args): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
      const dbl = args.double === true;
      if (args.ref !== undefined && args.ref !== null && String(args.ref).trim() !== "") {
        const refNum = Number(args.ref);
        const hit = Number.isInteger(refNum) ? uiRefs.get(refNum) : undefined;
        if (!hit) {
          return {
            output: "ERROR: unknown or stale ref — call computer_tree first, then pass a valid [ref=N] from its output.",
          };
        }
        // Package 8 (Session 3 RCA): ensure the ref's owning window is raised
        // before dispatching the physical click so an overlaying window (like
        // CanAgent) cannot intercept the click.
        if (hit.pid && hit.pid > 0) {
          await psFocusWindow({ pid: hit.pid }).catch(() => null);
        }
        await psClick(hit.x, hit.y, button, dbl);
        const labelHint =
          hit.source === "ocr" && /:\s*$/.test(hit.name.trim())
            ? ' (Note: this OCR text ends with ":" and is likely a static label rather than an input box — click the input area beside/below it or press Tab to focus the field.)'
            : "";
        return {
          output: `clicked ${button}${dbl ? " ×2" : ""} [ref=${hit.ref}] "${hit.name.slice(0, 60)}" (${hit.source}) at (${hit.x},${hit.y}) — computer_tree to observe.${labelHint}`,
        };
      }
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { output: "ERROR: computer_click needs {\"ref\":N} or {\"x\":…,\"y\":…} — get refs/coordinates from computer_tree." };
      }
      await psClick(x, y, button, dbl);
      return { output: `clicked ${button}${dbl ? " ×2" : ""} at (${Math.round(x)},${Math.round(y)}) — computer_tree to observe.` };
    },
  });

  tools.push({
    spec: {
      name: "computer_window",
      description:
        "[computer plugin] Manage desktop GUI application windows for E2E testing: " +
        "launch (detached with stdout/stderr log capture, waits for window, auto-cleaned on turn end), " +
        "focus (restore + bring window to foreground by pid/title), " +
        "log (read runtime stdout/stderr tracebacks of a launched app), " +
        "close (terminate an agent-launched GUI app cleanly by pid).",
      parameters: {
        action: "launch | focus | log | close (required)",
        command: "shell command to launch detached, e.g. \"python main.py\" (required for action=launch)",
        pid: "target PID (optional for focus/log/close)",
        title: "target window title substring (optional for focus)",
        wait_ms: "ms to wait for the launched window to appear (optional, default 4000, max 15000)",
        tail_lines: "number of log lines to return for action=log (optional, default 60)",
      },
      needsPermission: "computer",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const guard = winOnly();
      if (guard) return guard;
      const action = String(args.action ?? "").trim().toLowerCase();
      const cwd = ctx?.cwd || opts.workspace();

      if (action === "launch") {
        const command = String(args.command ?? "").trim();
        if (!command) return { output: "ERROR: computer_window launch needs {\"action\":\"launch\",\"command\":\"python main.py\"}" };
        // SECURITY LAW: GUI launch executes a real command — it MUST pass the
        // exact same bashguard classifier + bash approval gate as bashTool.
        const verdict = classifyBashCommand(command, cwd, { protectedPorts: ctx?.protectedPorts });
        if (verdict.verdict === "deny") throw new ToolError(verdict.reason);
        if (verdict.verdict === "ask") {
          const ok = ctx?.requestApproval ? await ctx.requestApproval(verdict.reason) : false;
          if (!ok) {
            return { output: `ERROR: BLOCKED by safety policy — user did not approve launching: ${verdict.reason}` };
          }
        }
        if (ctx?.approve) await ctx.approve("bash", { command });

        const logsDir = path.join(opts.workspace(), ".canagent", "gui-logs");
        ensureHiddenDirSync(logsDir);
        const logPath = path.join(logsDir, `gui-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
        const fd = fs.openSync(logPath, "a");
        const py = await detectPython(cwd);
        const runEnv = buildBashEnv(cwd, process.env, py);
        // On Windows, `detached: false` + `stdio: ["ignore", fd, fd]` + `child.unref()`
        // keeps the child non-blocking while preserving reliable stdout/stderr file
        // inheritance (libuv's `detached: true` sets DETACHED_PROCESS which drops
        // inherited stdio handles on cmd.exe).
        const child = spawn("cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
          cwd,
          env: runEnv,
          detached: false,
          windowsHide: true,
          windowsVerbatimArguments: true,
          stdio: ["ignore", fd, fd],
        });
        fs.closeSync(fd);
        const pid = child.pid ?? 0;
        if (!pid) return { output: "ERROR: failed to spawn GUI process (no PID returned)." };
        const entry: LaunchedGuiApp = { pid, command, logPath, startedAt: Date.now() };
        launchedApps.set(pid, entry);
        child.on("exit", (code) => {
          entry.exited = true;
          entry.exitCode = code;
        });
        child.unref();

        const waitMs = Math.max(500, Math.min(15_000, Number(args.wait_ms) || 4000));
        const deadline = Date.now() + waitMs;
        let win = null;
        while (Date.now() < deadline) {
          if (entry.exited) break;
          win = await psFindWindow({ pid, includeChildren: true }).catch(() => null);
          if (win) break;
          await new Promise((r) => setTimeout(r, 350));
        }
        if (entry.exited) {
          launchedApps.delete(pid);
          const tail = readLogTail(logPath, 60);
          return {
            output: `ERROR: launched process exited early (exit code: ${entry.exitCode ?? "?"}) — check startup log:\n${tail}`,
          };
        }
        if (win) {
          entry.guiPid = win.pid;
          entry.rect = { x: win.x, y: win.y, w: win.w, h: win.h };
          if (win.pid !== pid) launchedApps.set(win.pid, entry);
          // Raise the newly launched GUI window so immediate computer_tree / OCR sees it unoccluded
          await psFocusWindow({ pid: win.pid }).catch(() => null);
          return {
            output:
              `launched pid=${win.pid} (window="${win.title}", rect=${win.x},${win.y} ${win.w}x${win.h}) · log=${logPath}\n` +
              `Next: computer_tree {"pid":${win.pid}} to inspect controls/OCR, ` +
              `and computer_window {"action":"log","pid":${win.pid}} to check runtime errors.`,
          };
        }
        const tail = readLogTail(logPath, 30);
        return {
          output:
            `launched pid=${pid} (no visible top-level window appeared within ${waitMs}ms) · log=${logPath}\n` +
            `log tail:\n${tail}`,
        };
      }

      if (action === "focus") {
        const pid = args.pid !== undefined && Number.isFinite(Number(args.pid)) ? Math.trunc(Number(args.pid)) : undefined;
        const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
        if (pid === undefined && !title) {
          return { output: "ERROR: computer_window focus needs {\"action\":\"focus\",\"pid\":…} or {\"action\":\"focus\",\"title\":\"…\"}" };
        }
        const res = await psFocusWindow({ pid, title });
        return { output: res.ok ? res.note : `ERROR: ${res.note}` };
      }

      if (action === "log") {
        const pid = args.pid !== undefined && Number.isFinite(Number(args.pid)) ? Math.trunc(Number(args.pid)) : undefined;
        const tailLines = Number(args.tail_lines) || 60;
        let app = pid !== undefined ? launchedApps.get(pid) : undefined;
        if (!app && launchedApps.size > 0) {
          app = [...launchedApps.values()].sort((a, b) => b.startedAt - a.startedAt)[0];
        }
        if (!app) {
          return { output: "ERROR: no launched GUI app log found — launch the app with computer_window {\"action\":\"launch\",…} first." };
        }
        const status = app.exited ? `exited (code ${app.exitCode ?? "?"})` : "running";
        return {
          output: `log for pid=${app.guiPid ?? app.pid} (${status}) [${app.logPath}]:\n${readLogTail(app.logPath, tailLines)}`,
        };
      }

      if (action === "close") {
        const pid = args.pid !== undefined && Number.isFinite(Number(args.pid)) ? Math.trunc(Number(args.pid)) : undefined;
        if (pid === undefined) {
          const summary = await teardownLaunchedGuiApps();
          return { output: summary || "no agent-launched GUI apps currently running." };
        }
        const tracked = launchedApps.get(pid);
        if (!tracked) {
          const ok = ctx?.requestApproval
            ? await ctx.requestApproval(`Terminate external process PID ${pid} (not launched by computer_window)?`)
            : false;
          if (!ok) {
            return { output: `ERROR: PID ${pid} was not launched by CanAgent and termination was not approved.` };
          }
          await killPidTreeAsync(pid);
          return { output: `closed external PID ${pid}.` };
        }
        const pids = new Set<number>([tracked.pid]);
        if (tracked.guiPid) pids.add(tracked.guiPid);
        for (const p of pids) {
          await killPidTreeAsync(p);
          launchedApps.delete(p);
        }
        tracked.exited = true;
        return { output: `closed launched GUI app pid=${tracked.guiPid ?? tracked.pid}.` };
      }

      return { output: `ERROR: unknown computer_window action "${action}" (use launch | focus | log | close)` };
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
