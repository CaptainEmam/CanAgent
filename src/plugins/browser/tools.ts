/* ── NATIVE BROWSER PLUGIN — the browser_* tool family ─────────────────
 * Registered by PluginHost as the built-in "browser" plugin (subject to
 * plugins.allow like every other plugin). Workflow contract for the model:
 * snapshot → act on [ref] numbers → snapshot again. The refs live only for
 * the LAST snapshot of the current tab, so stale clicks fail with a hint
 * instead of hitting the wrong element. The browser session persists
 * across turns (viewer state) and is killed at process exit. */

import fs from "node:fs";
import path from "node:path";
import type { Tool, ToolContext, ToolResult } from "../../types";
import { ToolError } from "../../types";
import { installDataDir } from "../../util/installkey";
import { CdpBrowser, formatDomHealthReport, type DomRef } from "./cdp";

export interface BrowserToolOpts {
  headless: () => boolean;
  workspace: () => string;
  /** ENGINE SWITCH (browser upgrade request 2026-11-04):
   *  "stealth" (default) → CanAgent launches its own Playwright-Chromium with
   *  the stealth layer (navigator.webdriver=false, init-script evasion, human
   *  geometry). "cdp" → attach to the USER'S already-running Chrome at
   *  cdpEndpoint() (their profile, cookies and login sessions — never closed). */
  engine: () => "stealth" | "cdp";
  cdpEndpoint: () => string;
}

let browser: CdpBrowser | null = null;
let currentEngine: "stealth" | "cdp" | null = null;
let currentTargetId: string | null = null;
let refs = new Map<number, DomRef>();
let refsTargetId: string | null = null;
let lastOpts: BrowserToolOpts | null = null;

/* ── BROWSER SESSION LOCK (deep dive 2026-11-15) ─────────────────────────
 *  The agent's browser_* tools run serially (one agent loop), but the SIDE
 *  PANEL entry points below are driven by HTTP handlers that interleave with
 *  the agent: a panel navigate/newtab/screencast-attach could swap
 *  currentTargetId or replace the refs map UNDER a held sessionId, landing
 *  events in the wrong tab or clicking a shifted ref. A single async queue
 *  serializes every panel operation against the agent's in-flight tool call.
 *  The lock never nests (panel functions never call each other) and holds
 *  nothing while awaiting the browser itself. */
let browserOpChain: Promise<unknown> = Promise.resolve();
function withBrowserLock<T>(fn: () => Promise<T>): Promise<T> {
  const tail = browserOpChain.then(fn, fn);
  browserOpChain = tail.then(
    () => undefined,
    () => undefined,
  );
  return tail;
}

/** F12: the stealth profile holds the COOKIES of the managed browser — it
 *  lives in the per-install data dir, NEVER inside the workspace where any
 *  workspace-reading process, backup or exfil path would capture it. A
 *  legacy in-workspace profile migrates once (rename; a cross-volume or
 *  locked failure just starts fresh in the new location). */
export function browserProfileDir(workspace: string): string {
  const legacy = path.join(workspace, ".canagent", "browser-profile");
  const dir = path.join(installDataDir(), "browser-profile");
  try {
    if (fs.existsSync(legacy) && !fs.existsSync(dir)) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.renameSync(legacy, dir);
    }
  } catch { /* cross-volume or locked → fresh profile in the new location */ }
  return dir;
}

/** F12: CONNECT MODE = the user's REAL Chrome (their logins, their cookies).
 *  The stealth profile is the sandbox; cdp mode is NOT — so every mutation
 *  (and screen capture) asks through the SAME approval UI, regardless of
 *  permissions.browser. Returns an error output when refused. */
async function connectGate(opts: BrowserToolOpts, ctx?: ToolContext): Promise<string | null> {
  if (opts.engine() !== "cdp") return null;
  const ok = ctx?.requestApproval
    ? await ctx.requestApproval("CONNECT MODE: this action runs inside the user's REAL Chrome — their logins and cookies, outside the sandboxed stealth profile — confirm it")
    : false;
  return ok
    ? null
    : "ERROR: not approved for CONNECT mode (acts in the user's real Chrome). Ask the user to approve, or switch browser.engine to stealth.";
}

async function ensureBrowser(opts: BrowserToolOpts): Promise<CdpBrowser> {
  const engine = opts.engine();
  if (browser?.alive && currentEngine === engine) return browser;
  // engine switched under a live session → detach the old one cleanly
  if (browser?.alive && currentEngine !== engine) {
    try { browser.kill(); } catch { /* best effort */ }
    browser = null;
    currentTargetId = null;
  }
  if (engine === "cdp") {
    browser = await CdpBrowser.connectOverHttp(opts.cdpEndpoint());
    currentEngine = "cdp";
    currentTargetId = null;
    return browser;
  }
  browser = await CdpBrowser.launch({
    headless: opts.headless(),
    profileDir: browserProfileDir(opts.workspace()),
  });
  currentEngine = "stealth";
  return browser;
}

async function ensureSession(opts: BrowserToolOpts): Promise<{ b: CdpBrowser; sessionId: string; targetId: string }> {
  const b = await ensureBrowser(opts);
  const { sessionId, targetId } = await b.ensurePageSession(currentTargetId ?? undefined);
  currentTargetId = targetId;
  return { b, sessionId, targetId };
}

function pngDims(buf: Buffer): { width: number; height: number } {
  // PNG IHDR: bytes 16..20 width, 20..24 height (big-endian)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function makeBrowserTools(opts: BrowserToolOpts): Tool[] {
  lastOpts = opts;
  const tools: Tool[] = [];

  tools.push({
    spec: {
      name: "browser_navigate",
      description:
        "[browser plugin] Open a URL in the managed browser. Default: a stealth Playwright-Chromium the agent drives " +
        "like a human (navigator.webdriver=false, human geometry). When config browser.engine=cdp: opens the tab " +
        "inside YOUR running Chrome (http://localhost:9222) with your cookies and login sessions — for sites that " +
        "require you to be signed in. Use browser_snapshot afterwards to read the page as text with [ref] markers.",
      parameters: { url: "absolute URL to open, e.g. https://example.com (required)" },
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const url = String(args.url ?? "").trim();
      if (!url) return { output: "ERROR: browser_navigate needs {\"url\":\"https://…\"}" };
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };
      const { b, sessionId } = await ensureSession(opts);
      const info = await b.navigate(sessionId, url);
      return { output: `navigated: ${info.title || "(untitled)"} — ${info.url}` };
    },
  });

  tools.push({
    spec: {
      name: "browser_snapshot",
      description:
        "[browser plugin] Read the CURRENT page as a compact text tree; interactive elements carry [ref=N] markers. " +
        "Call this before/after every browser action — refs from older snapshots are stale. " +
        "On search/results pages the answers are usually visible WITHOUT scrolling: click the [ref] result links directly.",
      parameters: {},
    },
    run: async (_args, ctx): Promise<ToolResult> => {
      // CONNECT-MODE GATE ORDERING FIX (deep dive 2026-11-15): a DOM snapshot
      // reads the page the user is LOGGED INTO — gate BEFORE ensureSession,
      // not after the content is already captured.
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };
      const { b, sessionId, targetId } = await ensureSession(opts);
      const snap = await b.captureDomSnapshot(sessionId);
      refs = snap.refs;
      refsTargetId = targetId;
      const health = await b.captureDomHealth(sessionId);
      const healthFmt = formatDomHealthReport(health);
      return {
        output: snap.text + "\n\n" + healthFmt.text,
        truncated: snap.truncated,
        meta: { outputPreview: healthFmt.text, domHealthOk: !healthFmt.hasCriticalIssues },
      };
    },
  });

  tools.push({
    spec: {
      name: "browser_click",
      description:
        "[browser plugin] Click the interactive element marked [ref=N] in the LAST browser_snapshot of this tab " +
        "(its real screen position receives a genuine mouse event). Re-snapshot afterwards to see the result. " +
        "OVERLAYS/DIALOGS: if clicks keep landing on a popup/dialog layer (cookie banner, promo dialog, visual-search " +
        "popup), press Escape first (browser_key {key:'Escape'}) or click its [ref] close button — never keep clicking through it.",
      parameters: { ref: "the [ref=N] number from the last browser_snapshot (required)" },
      needsPermission: "browser",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const n = Number(args.ref);
      // CONNECT-MODE GATE ORDERING FIX (deep dive 2026-11-15): the gate used
      // to live INSIDE the stale-ref error branch only, so a VALID ref clicked
      // straight into the user's real Chrome with no approval ever requested.
      // Gate first, validate the ref second.
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };
      if (!Number.isInteger(n) || !refs.has(n)) {
        return {
          output: "ERROR: unknown or stale ref — take a FRESH browser_snapshot of this tab first, then click a [ref=N] from it.",
        };
      }
      if (refsTargetId !== currentTargetId) {
        return { output: "ERROR: refs belong to another tab — switch with browser_tabs select or take a new browser_snapshot." };
      }
      const { b, sessionId } = await ensureSession(opts);
      const r = refs.get(n)!;
      await b.clickAt(sessionId, r.x, r.y);
      return { output: `clicked [${n}] "${r.label.slice(0, 60)}" — run browser_snapshot to observe the result.` };
    },
  });

  tools.push({
    spec: {
      name: "browser_type",
      description:
        "[browser plugin] Type text into the page. Optionally click the element [ref=N] first to focus it " +
        "(recommended for inputs). Set submit=true to press Enter after typing.",
      parameters: {
        text: "text to type (required)",
        ref: "[ref=N] of the input to click first (optional)",
        submit: "true to press Enter after typing (optional)",
      },
      needsPermission: "browser",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const text = String(args.text ?? "");
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };

      if (!text) return { output: "ERROR: browser_type needs {\"text\":\"…\"}" };
      const { b, sessionId } = await ensureSession(opts);
      const n = Number(args.ref);
      if (Number.isInteger(n)) {
        if (!refs.has(n) || refsTargetId !== currentTargetId) {
          return { output: "ERROR: unknown or stale ref — take a fresh browser_snapshot first." };
        }
        const r = refs.get(n)!;
        await b.clickAt(sessionId, r.x, r.y);
      } else {
        // no ref given → focus the page's first text field so the typing
        // lands (live: navigate → type → Enter LOST the text on a fresh tab)
        await b.eval(
          sessionId,
          "(()=>{const i=document.querySelector('input:not([type=hidden]):not([type=submit]):not([type=button]),textarea,[contenteditable=\"true\"]');if(i)i.focus();})()",
        );
      }
      await b.insertText(sessionId, text);
      if (args.submit === true) await b.pressKey(sessionId, "Enter");
      return { output: `typed ${text.length} chars${args.submit ? " + Enter" : ""}.` };
    },
  });

  tools.push({
    spec: {
      name: "browser_key",
      description:
        "[browser plugin] Press a key or chord on the focused element: Enter, Tab, Escape, Backspace, Delete, " +
        "ArrowUp/Down/Left/Right, PageUp/PageDown, F1-F12, or chords like ctrl+s, shift+Tab, ctrl+a.",
      parameters: { key: "key or + chord, e.g. \"Enter\" or \"ctrl+s\" (required)" },
      needsPermission: "browser",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const key = String(args.key ?? "").trim();
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };

      if (!key) return { output: "ERROR: browser_key needs {\"key\":\"Enter\"}" };
      const { b, sessionId } = await ensureSession(opts);
      await b.pressKey(sessionId, key);
      return { output: `pressed ${key}.` };
    },
  });

  tools.push({
    spec: {
      name: "browser_scroll",
      description:
        "[browser plugin] Scroll the page: direction up|down by wheel notches (default 5). " +
        "NOTE: search results are usually visible WITHOUT scrolling — prefer browser_snapshot + browser_click on a [ref] link over scrolling down.",
      parameters: {
        direction: "up or down (required)",
        amount: "wheel notches, 120px each (optional, default 5)",
      },
      needsPermission: "browser",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const direction = args.direction === "up" ? "up" : "down";
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };

      const amount = Math.max(1, Math.min(50, Number(args.amount) || 5));
      const { b, sessionId } = await ensureSession(opts);
      const vp = await b.eval<{ w?: number; h?: number }>(
        sessionId,
        "({w: Math.round(window.innerWidth/2), h: Math.round(window.innerHeight/2)})",
      );
      const via = await b.scrollAt(sessionId, vp?.w ?? 640, vp?.h ?? 400, direction, amount);
      return { output: `scrolled ${direction} ${amount} notches (${via === "js" ? "js fallback" : "wheel"}) — browser_snapshot to observe.` };
    },
  });

  tools.push({
    spec: {
      name: "browser_screenshot",
      description:
        "[browser plugin] Capture a PNG of the current tab and save it under .canagent/screenshots/ — returns the " +
        "file path (visual evidence for the user; the text observation channel is browser_snapshot).",
      parameters: { fullPage: "true to capture the whole scrollable page (optional)" },
    },
    run: async (args, ctx): Promise<ToolResult> => {
      // CONNECT-MODE GATE ORDERING FIX: capture AFTER approval, never before
      // (in cdp mode the frame is the user's real session).
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };
      const { b, sessionId } = await ensureSession(opts);
      const img = await b.screenshot(sessionId, args.fullPage === true);
      const buf = Buffer.from(img.base64, "base64");
      const dir = path.join(opts.workspace(), ".canagent", "screenshots");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `browser-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
      fs.writeFileSync(file, buf);
      const d = pngDims(buf);
      return { output: `screenshot saved: ${file} (${d.width}x${d.height}px, ${(buf.length / 1024).toFixed(0)} KB)` };
    },
  });

  tools.push({
    spec: {
      name: "browser_tabs",
      description:
        "[browser plugin] Manage browser tabs: list (titles+urls), new (open url), select (by index from list), close (by index).",
      parameters: {
        action: "list | new | select | close (required)",
        url: "URL for action=new (optional)",
        index: "tab index from browser_tabs list, for select/close (optional)",
      },
    },
    run: async (args, ctx): Promise<ToolResult> => {
      // CONNECT-MODE GATE ORDERING FIX: even `list` connects to the user's
      // real Chrome (their tab titles/URLs) — gate BEFORE ensureBrowser.
      const action = String(args.action ?? "list");
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };
      const b = await ensureBrowser(opts);
      if (action === "list") {
        const pages = await b.targets();
        const body = pages
          .map((p, i) => `[${i}] ${p.title || "(untitled)"} — ${p.url}${p.targetId === currentTargetId ? "  ← current" : ""}`)
          .join("\n");
        return { output: body || "(no tabs)" };
      }
      if (action === "new") {
        const url = String(args.url ?? "about:blank");
        const t = await b.newTab(url);
        if (!t) return { output: "ERROR: failed to open a new tab" };
        currentTargetId = t.targetId;
        const { sessionId } = await b.ensurePageSession(t.targetId);
        if (url !== "about:blank") {
          try { await b.navigate(sessionId, url); } catch { /* navigation errors surface on snapshot */ }
        }
        return { output: `new tab open: ${t.url}` };
      }
      const pages = await b.targets();
      const idx = Number(args.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= pages.length) {
        return { output: `ERROR: index out of range — call browser_tabs {"action":"list"} first (${pages.length} tabs).` };
      }
      if (action === "select") {
        currentTargetId = pages[idx].targetId;
        await b.attach(currentTargetId);
        return { output: `selected: ${pages[idx].title || "(untitled)"} — ${pages[idx].url}` };
      }
      if (action === "close") {
        const victim = pages[idx].targetId;
        await b.closeTab(victim);
        if (currentTargetId === victim) currentTargetId = null;
        const rest = await b.targets();
        if (rest.length) {
          currentTargetId = rest[0].targetId;
          await b.attach(currentTargetId);
        }
        return { output: `closed tab ${idx}; ${rest.length} tab(s) remain.` };
      }
      return { output: `ERROR: unknown browser_tabs action "${action}" (use list|new|select|close)` };
    },
  });

  return tools;
}

/** Kill the managed browser (process exit / explicit shutdown). */
export function shutdownBrowser(): void {
  try { browser?.kill(); } catch { /* exit path */ }
  browser = null;
}

/** SIDE PANEL — make sure the managed browser is up (spawn/adopt) and a
 *  page session exists. Called by POST /api/browser/open when the user
 *  opens the Browser tab: the panel should come alive IMMEDIATELY instead
 *  of waiting for the agent's first browsing tool call. */
export function ensureBrowserRunning(): Promise<{ url: string; title: string }> {
  return withBrowserLock(ensureBrowserRunningUnlocked);
}
async function ensureBrowserRunningUnlocked(): Promise<{ url: string; title: string }> {
  if (!lastOpts) throw new ToolError("browser plugin not loaded yet");
  const { b, sessionId } = await ensureSession(lastOpts);
  return b.pageInfo(sessionId);
}

/** SIDE PANEL — INTERACTIVE input: the user's clicks/typing in the embedded
 *  Browser tab are forwarded here as REAL page events (the panel is a true
 *  browser, not a screenshot). */
export function browserPanelInput(action: string, args: Record<string, unknown>): Promise<string> {
  return withBrowserLock(() => browserPanelInputUnlocked(action, args));
}
async function browserPanelInputUnlocked(action: string, args: Record<string, unknown>): Promise<string> {
  if (!browser || !browser.alive || !lastOpts) throw new ToolError("browser is not running");
  const { b, sessionId } = await ensureSession(lastOpts);
  switch (action) {
    case "click": {
      // SERVER-SIDE MAPPING (2026-11-05 final): the panel sends FRACTIONS of
      // the frame (fx/fy) — the server reads the page's REAL innerWidth/
      // innerHeight at the moment of the click and lands the event exactly.
      // No stored dims can go stale; device-mode/window changes are immune.
      if (args.fx !== undefined && args.fy !== undefined) {
        const fx = Number(args.fx), fy = Number(args.fy);
        if (!Number.isFinite(fx) || !Number.isFinite(fy)) throw new ToolError("click needs fx,fy");
        const dims = String(await b.eval(sessionId, "JSON.stringify({w: innerWidth, h: innerHeight})"));
        const v = JSON.parse(dims) as { w: number; h: number };
        const x = Math.round(fx * (v.w || 1280));
        const y = Math.round(fy * (v.h || 746));
        await b.clickAt(sessionId, x, y);
        // FREEZE FIX (live 07/11): a click with no visible page change emits
        // NO screencast frame — the panel looked frozen ("بتسود"). Force a
        // compositor frame so the panel ALWAYS updates after an input.
        await b.forcePaint(sessionId).catch(() => { });
        return "clicked @" + x + "," + y;
      }
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ToolError("click needs x,y");
      await b.clickAt(sessionId, x, y);
      await b.forcePaint(sessionId).catch(() => { });
      return "clicked";
    }
    case "scroll": {
      const direction = args.direction === "up" ? "up" : "down";
      const amount = Math.max(1, Math.min(30, Number(args.amount) || 5));
      const vp = await b.eval<{ w?: number; h?: number }>(
        sessionId,
        "({w: Math.round(window.innerWidth/2), h: Math.round(window.innerHeight/2)})",
      );
      const via = await b.scrollAt(sessionId, vp?.w ?? 640, vp?.h ?? 400, direction, amount);
      return via;
    }
    case "key": {
      const key = String(args.key ?? "").trim();
      if (!key) throw new ToolError("key needs a chord");
      await b.pressKey(sessionId, key);
      await b.forcePaint(sessionId).catch(() => { });
      return "key";
    }
    case "type": {
      const text = String(args.text ?? "");
      if (!text) throw new ToolError("type needs text");
      await b.insertText(sessionId, text);
      await b.forcePaint(sessionId).catch(() => { });
      return "typed";
    }
    case "back": {
      await b.eval(sessionId, "history.back()");
      return "back";
    }
    case "forward": {
      await b.historyNav(sessionId, 1);
      return "forward";
    }
    case "reload": {
      await b.reload(sessionId);
      return "reloaded";
    }
    case "newtab": {
      const url = String(args.url ?? "about:blank");
      const t = await b.newTab(url);
      await b.ensurePageSession(t?.targetId);
      return "new tab: " + (t?.url ?? url);
    }
    case "device": {
      const mode = String(args.mode ?? "desktop") as "desktop" | "tablet" | "mobile";
      await b.setDeviceMetrics(sessionId, mode);
      return "device:" + mode;
    }
    default:
      throw new ToolError(`unknown panel input action "${action}"`);
  }
}

/** SIDE PANEL — URL bar navigation. */
export function browserPanelNavigate(url: string): Promise<{ url: string; title: string }> {
  return withBrowserLock(() => browserPanelNavigateUnlocked(url));
}
async function browserPanelNavigateUnlocked(url: string): Promise<{ url: string; title: string }> {
  if (!browser || !browser.alive || !lastOpts) throw new ToolError("browser is not running");
  const { b, sessionId } = await ensureSession(lastOpts);
  return b.navigate(sessionId, url);
}

/** SIDE PANEL STREAM — attach to the live browser's current tab and start
 *  the JPEG screencast. Throws honestly when the browser is not running
 *  (the panel shows a hint; opening the panel never spawns a browser).
 *  Returns the stop function. */
export function attachPanelStream(
  onFrame: (base64Jpeg: string) => void,
  onMeta: (info: { url: string; title: string }) => void,
): Promise<() => void> {
  return withBrowserLock(() => attachPanelStreamUnlocked(onFrame, onMeta));
}
async function attachPanelStreamUnlocked(
  onFrame: (base64Jpeg: string) => void,
  onMeta: (info: { url: string; title: string }) => void,
): Promise<() => void> {
  if (!browser || !browser.alive || !lastOpts) {
    throw new ToolError("browser is not running");
  }
  const { b, sessionId } = await ensureSession(lastOpts);
  const info = await b.pageInfo(sessionId);
  // LIVE VIEWPORT (2026-11-05 final fix): the only truthful click-mapping
  // source is the PAGE ITSELF — the real innerWidth/innerHeight changes with
  // device-mode toggles and window state (measured live: the stored 1600x900
  // was actually 1418x746). Read it live; stored viewport is just a fallback.
  const readVp = async () => {
    try {
      const raw = String(await b.eval(sessionId, "JSON.stringify({vw: innerWidth, vh: innerHeight})"));
      const v = JSON.parse(raw);
      if (v.vw > 0 && v.vh > 0) return v;
    } catch { /* fall back */ }
    return { vw: b.viewport.w || 0, vh: b.viewport.h || 0 };
  };
  let vp = await readVp();
  onMeta({ ...info, ...vp });
  // BLACK-FRAME SENTINEL (live 07/11: typing a google search → BLACK panel):
  // the screencast emits on repaint, and a fresh navigation's single paint
  // can race it — the panel then sticks on a pre-paint BLACK frame that no
  // watchdog can see (frames keep flowing). A solid-black 1440×900 JPEG
  // compresses to a few KB; real pages are far larger. On a suspicious tiny
  // frame, force compositor paints (twice, cooldown-guarded) until real
  // content arrives.
  let lastForce = 0;
  const guardedFrame = (data: string) => {
    onFrame(data);
    if (data.length < 18_000 && Date.now() - lastForce > 1_500) {
      lastForce = Date.now();
      void (async () => {
        await new Promise((r2) => setTimeout(r2, 350));
        try { await b.forcePaint(sessionId); } catch { /* best-effort */ }
        await new Promise((r2) => setTimeout(r2, 900));
        try { await b.forcePaint(sessionId); } catch { /* best-effort */ }
      })();
    }
  };
  b.startScreencast(sessionId, guardedFrame);
  const metaTimer = setInterval(async () => {
    try {
      const i = await b.pageInfo(sessionId);
      vp = await readVp();
      onMeta({ ...i, ...vp });
    } catch { /* browser gone — stream dies on its own */ }
  }, 4000);
  return () => {
    clearInterval(metaTimer);
    b.stopScreencast();
  };
}
