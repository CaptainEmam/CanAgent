/* ── NATIVE BROWSER PLUGIN — zero-dependency CDP client ────────────────
 * Real browser control for CanAgent without a single npm package:
 * Microsoft Edge (preinstalled on Windows; Chrome as fallback) is launched
 * with --remote-debugging-port=0, the actual port is read from the
 * DevToolsActivePort file in the profile dir, and the client speaks the
 * Chrome DevTools Protocol over Node 22's BUILT-IN WebSocket (undici).
 *
 * Tool workflow = the industry-proven refs pattern (Playwright MCP /
 * Claude computer-use): browser_snapshot renders the DOM as a TEXT tree
 * with [ref=N] markers on interactive elements (works with vision-less
 * local models), and browser_click/type act on those refs through real
 * input events. Works headless or headed (default headed — the user
 * watches the browser work). */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolError } from "../../types";

const BROWSER_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

/** DEFAULT ENGINE BINARY (browser upgrade request 2026-11-04): Playwright's
 *  own Chromium build — preferred over system Edge/Chrome because it is
 *  version-pinned, freshly patched, and the exact build Playwright tests.
 *  Resolution order: Playwright Chromium (ms-playwright cache, then the
 *  project's node_modules local-browsers) → system Edge → system Chrome. */
export function findPlaywrightChromium(): string | null {
  const bases = [
    path.join(os.homedir(), "AppData", "Local", "ms-playwright"),
    path.join(process.cwd(), "node_modules", "playwright-core", ".local-browsers"),
  ];
  for (const base of bases) {
    try {
      if (!fs.existsSync(base)) continue;
      const dirs = fs.readdirSync(base)
        .filter((d) => /^chromium-\d+/.test(d) && !/headless_shell/.test(d))
        .sort()
        .reverse();
      for (const d of dirs) {
        for (const rel of ["chrome-win64\\chrome.exe", "chrome-win\\chrome.exe"]) {
          const exe = path.join(base, d, rel);
          try { if (fs.existsSync(exe)) return exe; } catch { /* next */ }
        }
      }
    } catch { /* next base */ }
  }
  return null;
}

export function findBrowserExe(preferPlaywright = true): string | null {
  if (preferPlaywright) {
    const pw = findPlaywrightChromium();
    if (pw) return pw;
  }
  for (const p of BROWSER_CANDIDATES) {
    try { if (fs.existsSync(p)) return p; } catch { /* keep looking */ }
  }
  return null;
}

/* ── STEALTH LAYER (browser upgrade request: "يستخدمه كأنه بشري") ────────
 *  Two layers, both consistency-first (a REAL browser reporting REAL values
 *  is far harder to fingerprint than a mangled one):
 *   1. LAUNCH FLAGS — `--disable-blink-features=AutomationControlled` makes
 *      Chromium itself report navigator.webdriver === false (no JS patching
 *      needed for the #1 bot check), and we never pass --enable-automation.
 *   2. PAGE INIT SCRIPT — injected per tab before any page JS runs: a
 *      webdriver guard, window.chrome runtime stub, realistic navigator
 *      languages/plugins, and the permissions-query patch. Deliberately NO
 *      UA/WebGL forgery: forged strings that disagree with the rest of the
 *      fingerprint are the EASIEST bots to catch. */
export const STEALTH_LAUNCH_ARGS = [
  "--disable-blink-features=AutomationControlled",
];

export const STEALTH_INIT_SCRIPT = `
(() => {
  try {
    if (navigator.webdriver === true) {
      Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false, configurable: true });
    }
    if (!window.chrome) window.chrome = { runtime: {} };
    try {
      // headless=new builds ship window.chrome WITHOUT .runtime (a known
      // automation tell) — real headed Chrome always has it
      window.chrome.runtime = window.chrome.runtime || {
        connect: () => ({}), sendMessage: () => {}, getManifest: () => ({}), id: undefined,
      };
    } catch (e) {}
    try {
      Object.defineProperty(navigator, "languages", { get: () => (navigator.language || "en-US").startsWith("ar") ? ["ar-EG", "ar", "en-US", "en"] : ["en-US", "en"], configurable: true });
    } catch (e) {}
    try {
      Object.defineProperty(navigator, "plugins", { get: () => {
        const arr = [{ name: "PDF Viewer" }, { name: "Chrome PDF Viewer" }, { name: "Chromium PDF Viewer" }, { name: "Microsoft Edge PDF Viewer" }, { name: "WebKit built-in PDF" }];
        arr.item = (i) => arr[i] || null; arr.namedItem = (n) => arr.find((p) => p.name === n) || null;
        arr.refresh = () => {};
        return arr;
      }, configurable: true });
    } catch (e) {}
    try {
      const orig = window.Notification && Notification.permission;
      if (window.Notification && navigator.permissions && navigator.permissions.query) {
        const q = navigator.permissions.query.bind(navigator.permissions);
        navigator.permissions.query = (p) => p && p.name === "notifications"
          ? Promise.resolve({ state: orig === "default" ? "prompt" : orig, onchange: null })
          : q(p);
      }
    } catch (e) {}
  } catch (e) { /* never break the page over stealth */ }
})();`;

/** THE ONE VIEWPORT (2026-11-05 user spec: "خلي وضع واحد فقط وثبت احداثياته
 *  ليا وللوكيل"): a single PINNED desktop viewport for every launch — no
 *  randomization, no device-mode cycling, no clearing. The stealth screencast
 *  is 1:1 with this, the panel click mapping reads exactly this, and the
 *  agent's Emulation override forces exactly this. One truth, zero drift. */
export const PANEL_VIEWPORT = { w: 1440, h: 900 };

/** UA CORRECTION (live pressure test 2026-11-04: the fingerprint battery
 *  caught `HeadlessChrome` inside the UA of --headless=new on Chromium 1248):
 *  build the standard-Chrome UA from the engine's REAL version (read from
 *  playwright's browsers.json, matched by the install's revision directory)
 *  — same engine, same version, minus the headless marker. Not a forgery: a
 *  correction that agrees with everything else the page can see. */
export function stealthUserAgent(exePath: string): string | null {
  const revMatch = /chromium-(\d+)/.exec(exePath);
  if (!revMatch) return null;
  for (const bj of [
    // VENDORED FIRST (node_modules has vanished repeatedly on this machine —
    // the stealth UA must never depend on it): .tools/playwright/browsers.json
    path.join(process.cwd(), ".tools", "playwright", "browsers.json"),
    path.join(process.cwd(), "node_modules", "playwright-core", "browsers.json"),
  ]) {
    try {
      if (!fs.existsSync(bj)) continue;
      const j = JSON.parse(fs.readFileSync(bj, "utf8")) as {
        browsers?: Array<{ name?: string; revision?: string; browserVersion?: string }>;
      };
      const entry = (j.browsers ?? []).find(
        (e) => e.name === "chromium" && String(e.revision) === revMatch[1] && e.browserVersion,
      );
      if (entry?.browserVersion) {
        const major = entry.browserVersion.split(".")[0];
        return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
      }
    } catch { /* next candidate */ }
  }
  return null;
}

/* Node 22 ships a stable global WebSocket (undici). Minimal local typing so
 * the compile does not depend on the @types/node lib surface. */
interface WsLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "message" | "close" | "error", cb: (ev: { data?: unknown }) => void): void;
}
const WebSocketCtor =
  (globalThis as unknown as { WebSocket?: new (url: string) => WsLike }).WebSocket;

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export interface CdpTargetInfo {
  targetId: string;
  type: string;
  title: string;
  url: string;
}

export interface DomRef {
  x: number;
  y: number;
  label: string;
  /** Lowercased HTML tag name (e.g. "input", "button", "a") for occlusion checks. */
  tag?: string;
  /** href for link refs — powers the CLICK MENU that survives truncation. */
  href?: string;
}

export interface DomSnapshotResult {
  text: string;
  refs: Map<number, DomRef>;
  url: string;
  title: string;
  truncated: boolean;
}

const DEFAULT_SEND_MS = 15_000;
/** Input events must be acknowledged near-instantly — a longer wait here
 *  just burned model rounds (live: wheel timeouts hung 15s each). */
const INPUT_SEND_MS = 5_000;
/** Tight snapshot budgets: an oversized blob made the local model burn its
 *  WHOLE generation budget on analysis and return empty (live: "empty model
 *  reply — analysis consumed the budget" ×2 → honest turn abort). The CLICK
 *  MENU at the top carries the actionable part; the model should CLICK,
 *  not read novels. */
const SNAPSHOT_LINE_CAP = 150;
const SNAPSHOT_CHAR_CAP = 9_000;
const INTERACTIVE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "OPTION", "SUMMARY", "LABEL"]);
const INTERACTIVE_ROLES = new Set([
  "button", "link", "checkbox", "radio", "textbox", "searchbox", "combobox",
  "menuitem", "tab", "switch", "slider", "option", "menuitemcheckbox", "menuitemradio",
]);

/** F12: navigable schemes — http(s) and about: ONLY. file:/data: render
 *  local/inline content the snapshot then reads into model context (a
 *  local-file read path that bypasses the workspace jail); every other
 *  scheme (javascript:, ws:, custom handlers) is refused. */
export function isNavigableUrl(url: string): boolean {
  return /^(https?:\/\/|about:)/i.test(String(url ?? "").trim());
}

export interface DomHealthReport {
  consoleErrors: string[];
  networkErrors?: string[];
  dialogs?: string[];
  bodyTextLen: number;
  totalImgs: number;
  visibleImgs: number;
  brokenImgs: string[];
  hiddenImgs: number;
  overflowPx: number;
}

/** Format a compact, model-readable `[DOM HEALTH]` summary from real rendered
 *  DOM + CDP console/exception/network/dialog diagnostics. Critical issues
 *  (uncaught JS / console errors, HTTP 4xx/5xx or failed network requests,
 *  broken images, ALL images hidden/0x0, or blank page) set
 *  `hasCriticalIssues = true`; partial hidden images (e.g. modals/carousels),
 *  JS dialogs, and mild overflow stay informational so healthy pages never
 *  false-fail. */
export function formatDomHealthReport(h: DomHealthReport): { text: string; hasCriticalIssues: boolean } {
  const issues: string[] = [];
  const netErrors = h.networkErrors ?? [];
  const dialogs = h.dialogs ?? [];
  if (h.consoleErrors.length > 0) {
    const sample = h.consoleErrors
      .slice(0, 3)
      .map((e) => e.replace(/\s+/g, " ").trim().slice(0, 140))
      .join(" | ");
    const more = h.consoleErrors.length > 3 ? ` (+${h.consoleErrors.length - 3} more)` : "";
    issues.push(`- JS/Console errors (${h.consoleErrors.length}): ${sample}${more}`);
  }
  if (netErrors.length > 0) {
    const sample = netErrors
      .slice(0, 3)
      .map((e) => e.replace(/\s+/g, " ").trim().slice(0, 140))
      .join(" | ");
    const more = netErrors.length > 3 ? ` (+${netErrors.length - 3} more)` : "";
    issues.push(`- Network errors (${netErrors.length}): ${sample}${more}`);
  }
  if (h.brokenImgs.length > 0) {
    const sample = h.brokenImgs.slice(0, 3).join(", ");
    const more = h.brokenImgs.length > 3 ? ` (+${h.brokenImgs.length - 3} more)` : "";
    issues.push(`- Broken images (${h.brokenImgs.length}/${h.totalImgs}): ${sample}${more}`);
  }
  if (h.totalImgs > 0 && h.visibleImgs === 0 && h.hiddenImgs > 0) {
    issues.push(
      `- All ${h.totalImgs} <img> element(s) are hidden or zero-sized (check display:none / visibility / CSS sizing)`,
    );
  }
  if (h.bodyTextLen === 0 && h.visibleImgs === 0) {
    issues.push("- Blank page: document.body has no visible text or images");
  }

  const notes: string[] = [];
  if (dialogs.length > 0) {
    const sample = dialogs.slice(-2).join(" | ");
    notes.push(`JS dialog(s) (${dialogs.length}): ${sample}`);
  }
  if (h.hiddenImgs > 0 && h.visibleImgs > 0) notes.push(`${h.hiddenImgs} hidden/offscreen img(s)`);
  if (h.overflowPx > 24) notes.push(`horizontal overflow +${h.overflowPx}px`);

  if (issues.length > 0) {
    if (notes.length) issues.push(`- Layout/Dialog notes: ${notes.join("; ")}`);
    return {
      text: "[DOM HEALTH] ISSUES DETECTED:\n" + issues.join("\n"),
      hasCriticalIssues: true,
    };
  }
  const imgPart = h.totalImgs > 0 ? `, ${h.visibleImgs}/${h.totalImgs} images loaded & visible` : "";
  const notePart = notes.length ? ` (${notes.join("; ")})` : "";
  return {
    text: `[DOM HEALTH] OK — 0 JS/console/network errors${imgPart}${notePart}`,
    hasCriticalIssues: false,
  };
}

/** True when a CDP error indicates the cached flattened sessionId/target
 *  became stale (e.g. Chromium renderer swap on navigation or closed tab). */
export function isStaleCdpSessionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /Session with given id not found|Target closed|Inspected target navigated or closed|No target with given id found/i.test(msg);
}

export class CdpBrowser {
  private proc: ChildProcess | null = null;
  private ws: WsLike | null = null;
  private port = 0;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private eventHandlers = new Map<string, Array<(params: Record<string, unknown>, sessionId?: string) => void>>();
  private sessions = new Map<string, string>(); // targetId → flattened sessionId
  private snapshotEnabled = new Set<string>();
  private consoleErrors = new Map<string, string[]>(); // sessionId → captured JS/console/log errors
  private networkErrors = new Map<string, string[]>(); // sessionId → captured HTTP 4xx/5xx & failed requests
  private dialogs = new Map<string, string[]>(); // sessionId → captured JS alert/confirm/prompt dialogs
  private errorListenersWired = false;
  private stderrTail = "";
  private dead = false;
  private screencastOff: (() => void) | null = null;

  private constructor(readonly exe: string, readonly profileDir: string) {}

  /** OWNERSHIP (browser upgrade request 2026-11-04): a LAUNCHED browser is
   *  ours — closing it on shutdown is correct. A CONNECTED browser (the
   *  user's own Chrome via CDP, carrying their login sessions) is NOT ours —
   *  shutdown must NEVER close it, only detach the socket. */
  private owned = true;
  /** F12: false = attached to the USER'S real Chrome (connect mode) — tools
   *  use this to force the connect-mode approval gate. */
  isOwned(): boolean { return this.owned; }
  /** Human desktop viewport, randomized ONCE per browser instance (live
   *  pressure test: `--window-size` alone left innerHeight at 557px — window
   *  chrome ate it; Emulation override gives the page a true human viewport). */
  viewport = { w: 0, h: 0 }; // panel reads it for exact click mapping

  get alive(): boolean {
    // adopted instances have no tracked proc — the live WebSocket IS the truth
    return !this.dead && this.ws !== null;
  }

  /** Launch — or ADOPT an already-running instance holding this profile.
   *
   * Chromium allows exactly ONE browser process per user-data-dir: any
   * second spawn hands its args to the survivor and exits code=0. Tracking
   * the spawned process alone therefore produced the live "browser exited
   * (code=0)" storm (and a pile of about:blank tabs — every retry opened
   * one in the surviving window). The fix: probe the real debug port
   * (/json/version — the file alone can be STALE from a killed run),
   * adopt the live instance, and reconnect transparently whenever the
   * tracked process exits. */
  static async launch(opts: {
    headless: boolean;
    profileDir: string;
    startupTimeoutMs?: number;
  }): Promise<CdpBrowser> {
    const exe = findBrowserExe();
    if (!exe) {
      throw new ToolError(
        "no Chromium browser found — install Microsoft Edge or Google Chrome (they ship the DevTools protocol this tool drives)",
      );
    }
    if (!WebSocketCtor) throw new ToolError("Node runtime lacks the built-in WebSocket (need Node ≥ 22)");
    fs.mkdirSync(opts.profileDir, { recursive: true });
    const portFile = path.join(opts.profileDir, "DevToolsActivePort");
    const timeoutMs = opts.startupTimeoutMs ?? 35_000;
    const b = new CdpBrowser(exe, opts.profileDir);

    // ADOPT FIRST: a live instance on this profile is reused as-is — UNLESS
    // its window mode conflicts with the request (embedded-only default):
    // a leftover HEADED window is retired and a headless one spawns instead.
    const existing = readPortFile(portFile);
    if (existing) {
      const probe = await probeHttp(existing.port);
      if (probe) {
        const wantedMode = opts.headless ? "headless" : "headed";
        const markerMode = readModeMarker(opts.profileDir);
        if (markerMode && markerMode !== wantedMode) {
          await retireInstance(probe.wsUrl);
          try { fs.rmSync(portFile, { force: true }); } catch { /* best effort */ }
        } else {
          b.port = existing.port;
          await b.connectWs(probe.wsUrl, timeoutMs);
          void b.tidyTabs();
          return b;
        }
      }
    }

    // SPAWN fresh (stale port file removed — it lies about a dead port)
    try { fs.rmSync(portFile, { force: true }); } catch { /* best effort */ }
    const spawnStart = Date.now();
    const args = [
      `--remote-debugging-port=0`,
      `--user-data-dir=${opts.profileDir}`,
      ...(opts.headless ? ["--headless=new"] : []),
      // STEALTH layer 1 (browser upgrade request): Chromium itself reports
      // navigator.webdriver === false — no JS patch needed for the #1 check
      ...STEALTH_LAUNCH_ARGS,
      // UA correction: --headless=new ships "HeadlessChrome" in the UA —
      // replace it with the SAME engine's standard-Chrome UA (real version)
      ...(stealthUserAgent(exe) ? [`--user-agent=${stealthUserAgent(exe)}`] : []),
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-session-crashed-bubble",
      "--hide-crash-restore-bubble",
      // automation hygiene: Chromium throttles/pauses OCCLUDED windows —
      // the managed window often sits BEHIND the CanAgent app, and a
      // throttled renderer is what made Input.dispatchMouseEvent (mouse
      // wheel) time out live while navigate/type kept working
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--disable-features=CalculateNativeWinOcclusion",
      // pinned viewport (single fixed mode — see PANEL_VIEWPORT)
      `--window-size=${PANEL_VIEWPORT.w},${PANEL_VIEWPORT.h}`,
      "about:blank",
    ];
    b.proc = spawn(exe, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    b.viewport = { ...PANEL_VIEWPORT };
    // remember the mode this instance was spawned in — adopt decisions later
    // compare it against the requested mode (embedded-only default)
    try { fs.writeFileSync(path.join(opts.profileDir, ".canagent-managed-mode"), opts.headless ? "headless" : "headed", "utf8"); } catch { /* best effort */ }
    b.proc.stderr?.setEncoding("utf8");
    b.proc.stderr?.on("data", (c: string) => {
      b.stderrTail = (b.stderrTail + c).slice(-2000);
    });
    b.proc.on("exit", (code) => {
      void b.recoverOrDie(`browser exited (code=${code}) ${b.stderrTail.split("\n").slice(-2).join(" ").trim()}`);
    });

    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const lines = readPortFile(portFile);
      if (lines && fs.statSync(portFile).mtimeMs >= spawnStart - 1500) {
        // the file is FRESH (written after this spawn) — but the socket may
        // bind a beat later, so judge by /json/version, not by the file
        const probe = await probeHttp(lines.port);
        if (probe) {
          b.port = lines.port;
          await b.connectWs(probe.wsUrl, timeoutMs);
          void b.tidyTabs();
          return b;
        }
      }
      if (b.proc.exitCode !== null) {
        // handoff: our process exited cleanly — is another instance alive?
        const lines2 = readPortFile(portFile);
        const probe = lines2 ? await probeHttp(lines2.port) : null;
        if (probe) {
          b.port = lines2!.port;
          await b.connectWs(probe.wsUrl, timeoutMs);
          void b.tidyTabs();
          return b;
        }
        throw new ToolError(`browser failed to start (code=${b.proc.exitCode}): ${b.stderrTail.split("\n").slice(-3).join(" ").trim()}`);
      }
      if (Date.now() > deadline) throw new ToolError("browser startup timeout (DevTools port never became ready)");
      await sleep(200);
    }
  }

  /** The tracked process exited — probe before declaring death: a live
   *  instance may still serve the same debug port (handoff / ws glitch). */
  private async recoverOrDie(cause: string): Promise<void> {
    if (this.dead) return;
    // connect-mode: nothing to recover — the user's Chrome is its own master
    if (!this.owned) {
      this.dead = true;
      this.rejectAll(new ToolError(`the connected browser (CDP) dropped: ${cause}`));
      return;
    }
    await sleep(400);
    if (this.dead) return;
    const lines = readPortFile(path.join(this.profileDir, "DevToolsActivePort"));
    const probe = lines ? await probeHttp(lines.port) : null;
    if (probe) {
      this.port = lines!.port;
      try {
        await this.connectWs(probe.wsUrl, 5000);
        return; // adopted — in-flight calls continue on the new socket
      } catch { /* fall through to an honest death */ }
    }
    this.dead = true;
    this.rejectAll(new ToolError(cause));
  }

  /** Close duplicate about:blank tabs the retry storm left behind (this
   *  profile is CanAgent-dedicated — every tab in it is ours). */
  private async tidyTabs(): Promise<void> {
    try {
      const pages = await this.targets();
      const blanks = pages.filter((p) => p.url === "about:blank" || p.url === "");
      for (const t of blanks.slice(1)) await this.closeTab(t.targetId);
    } catch { /* housekeeping is best-effort */ }
  }

  /** Kill the managed browser: Browser.close over CDP (works for adopted
   *  instances too), then process kill as backup. CONNECTED browsers (the
   *  user's own Chrome — owned=false) are only DETACHED, never closed. */
  kill(): void {
    this.dead = true;
    this.rejectAll(new ToolError("browser closed"));
    if (this.owned) {
      try {
        this.ws?.send(JSON.stringify({ id: this.nextId++, method: "Browser.close", params: {} }));
      } catch { /* best effort */ }
    }
    try { this.ws?.close(); } catch { /* already gone */ }
    this.ws = null;
    const proc = this.proc;
    this.proc = null;
    if (this.owned && proc && proc.exitCode === null) {
      try { proc.kill(); } catch { /* already gone */ }
    }
  }

  /** CONNECT MODE (browser upgrade request 2026-11-04): attach to the USER'S
   *  already-running Chrome via the DevTools HTTP endpoint (default
   *  http://localhost:9222) — their real profile, real cookies, real login
   *  sessions. The user starts Chrome once with --remote-debugging-port=9222;
   *  the agent then drives a tab inside it like any other page. The browser
   *  is NEVER closed by CanAgent (owned=false). */
  static async connectOverHttp(endpoint: string): Promise<CdpBrowser> {
    if (!WebSocketCtor) throw new ToolError("Node runtime lacks the built-in WebSocket (need Node ≥ 22)");
    const base = endpoint.replace(/\/+$/, "");
    let wsUrl = "";
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      const res = await fetch(`${base}/json/version`, { signal: ctrl.signal });
      clearTimeout(timer);
      const j = (await res.json()) as { webSocketDebuggerUrl?: string };
      wsUrl = j.webSocketDebuggerUrl ?? "";
    } catch { /* fall through to the honest error */ }
    if (!wsUrl) {
      throw new ToolError(
        `no Chrome answering at ${base} — for login-session browsing start YOUR Chrome once with: ` +
          `chrome.exe --remote-debugging-port=9222 (keep it open; the agent attaches to it, uses your cookies, and never closes it)`,
      );
    }
    const b = new CdpBrowser("", "");
    b.owned = false;
    // targets()/httpJson hit http://127.0.0.1:<this.port>/json/list — in
    // connect mode nothing set it (port 0 → fetch failed). Derive it from
    // the endpoint the caller passed.
    b.port = Number(new URL(base).port) || 9222;
    await b.connectWs(wsUrl, 8000);
    return b;
  }

  /** Connect the browser-level WebSocket with short retries — the socket
   *  can refuse briefly while the debug server binds after the port file
   *  appears. A dropped connection later goes through recoverOrDie. */
  private async connectWs(wsUrl: string, timeoutMs: number): Promise<void> {
    let lastErr = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await new Promise<void>((resolve, reject) => {
          const ws = new WebSocketCtor!(wsUrl);
          let settled = false;
          ws.addEventListener("open", () => {
            if (settled) return;
            settled = true;
            this.ws = ws;
            // Any previous socket's flattened sessionIds are invalid on a fresh connection.
            this.sessions.clear();
            this.snapshotEnabled.clear();
            resolve();
          });
          ws.addEventListener("message", (ev) => this.onMessage(String(ev.data ?? "")));
          ws.addEventListener("close", () => {
            if (this.ws === ws) {
              this.ws = null;
              if (!this.dead) void this.recoverOrDie("browser debug connection closed");
            }
          });
          ws.addEventListener("error", () => {
            if (settled) return;
            settled = true;
            reject(new ToolError(`WebSocket connect failed to ${wsUrl.replace(/^ws:\/\/[^/]+/, "ws://127.0.0.1:<port>")}`));
          });
          setTimeout(() => {
            if (!settled) {
              settled = true;
              try { ws.close(); } catch { /* never opened */ }
              reject(new ToolError("browser WebSocket handshake timeout"));
            }
          }, Math.max(3000, Math.min(timeoutMs, 6000)));
        });
        this.dead = false;
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        await sleep(400);
      }
    }
    throw new ToolError(`browser WebSocket connect failed after retries — ${lastErr}`);
  }

  /* ── transport ── */

  private onMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw); } catch { return; }
    if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        const e = msg.error as { message?: string };
        p.reject(new ToolError(`CDP ${String(e.message ?? JSON.stringify(msg.error))}`));
      } else {
        p.resolve((msg.result ?? {}) as Record<string, unknown>);
      }
      return;
    }
    if (typeof msg.method === "string") {
      const handlers = this.eventHandlers.get(msg.method);
      if (handlers) {
        for (const h of handlers) h((msg.params ?? {}) as Record<string, unknown>, msg.sessionId as string | undefined);
      }
    }
  }

  private send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs = DEFAULT_SEND_MS): Promise<T> {
    const ws = this.ws;
    if (!ws || this.dead || !this.alive) {
      return Promise.reject(new ToolError("browser is not running (call a browser tool to relaunch it)"));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ToolError(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (v: Record<string, unknown>) => void,
        reject,
        timer,
      });
      try {
        ws.send(JSON.stringify(sessionId ? { id, method, params: params ?? {}, sessionId } : { id, method, params: params ?? {} }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new ToolError(`CDP write failed: ${String(err)}`));
      }
    });
  }

  private on(method: string, cb: (params: Record<string, unknown>, sessionId?: string) => void): () => void {
    const list = this.eventHandlers.get(method) ?? [];
    list.push(cb);
    this.eventHandlers.set(method, list);
    return () => {
      const l = this.eventHandlers.get(method);
      if (l) this.eventHandlers.set(method, l.filter((x) => x !== cb));
    };
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  /* ── tab (target) management over the DevTools HTTP endpoints ── */

  private async httpJson(pathname: string, method: "GET" | "PUT" = "GET"): Promise<unknown> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}${pathname}`, { method, signal: ctrl.signal });
      const text = await res.text();
      try { return JSON.parse(text); } catch { return text; }
    } finally {
      clearTimeout(timer);
    }
  }

  async targets(): Promise<CdpTargetInfo[]> {
    const list = await this.httpJson("/json/list");
    if (!Array.isArray(list)) return [];
    return list
      .filter((t): t is Record<string, string> => typeof t === "object" && t !== null)
      .filter((t) => t.type === "page")
      .map((t) => ({ targetId: t.id, type: t.type, title: t.title ?? "", url: t.url ?? "" }));
  }

  async newTab(url: string): Promise<CdpTargetInfo | null> {
    const t = await this.httpJson(`/json/new?${encodeURIComponent(url)}`, "PUT");
    if (t && typeof t === "object" && typeof (t as Record<string, string>).id === "string") {
      const r = t as Record<string, string>;
      return { targetId: r.id, type: "page", title: r.title ?? "", url: r.url ?? url };
    }
    return null;
  }

  async closeTab(targetId: string): Promise<void> {
    await this.httpJson(`/json/close/${targetId}`);
    this.invalidateSession(targetId);
  }

  /** Purge a cached flattened session (by targetId OR sessionId) along with its
   *  domain/error state so the next ensurePageSession() performs a clean attach. */
  invalidateSession(targetIdOrSessionId: string): void {
    if (!targetIdOrSessionId) return;
    let targetId: string | undefined;
    let sessionId: string | undefined;
    if (this.sessions.has(targetIdOrSessionId)) {
      targetId = targetIdOrSessionId;
      sessionId = this.sessions.get(targetIdOrSessionId);
    } else {
      sessionId = targetIdOrSessionId;
      for (const [tid, sid] of this.sessions.entries()) {
        if (sid === targetIdOrSessionId) {
          targetId = tid;
          break;
        }
      }
    }
    if (targetId) this.sessions.delete(targetId);
    if (sessionId) {
      this.snapshotEnabled.delete(sessionId);
      this.consoleErrors.delete(sessionId);
      this.networkErrors.delete(sessionId);
      this.dialogs.delete(sessionId);
    }
  }

  private recordBucket(map: Map<string, string[]>, sessionId: string | undefined, msg: string, cap = 25): void {
    if (!sessionId) return;
    const clean = String(msg || "").replace(/\s+/g, " ").trim().slice(0, 260);
    if (!clean) return;
    let list = map.get(sessionId);
    if (!list) {
      list = [];
      map.set(sessionId, list);
    }
    if (list[list.length - 1] === clean) return; // dedup consecutive identical entries
    if (list.length < cap) list.push(clean);
  }

  private recordConsoleError(sessionId: string | undefined, msg: string): void {
    this.recordBucket(this.consoleErrors, sessionId, msg, 25);
  }

  private ensureErrorListeners(): void {
    if (this.errorListenersWired) return;
    this.errorListenersWired = true;
    this.on("Runtime.exceptionThrown", (params, sid) => {
      const det = (params.exceptionDetails ?? {}) as {
        text?: string;
        lineNumber?: number;
        exception?: { description?: string; value?: unknown };
      };
      const raw =
        det.exception?.description ||
        (det.exception?.value !== undefined ? String(det.exception.value) : "") ||
        det.text ||
        "Uncaught JS exception";
      const firstLine = String(raw).split(/\r?\n/)[0] || "Uncaught JS exception";
      const loc = typeof det.lineNumber === "number" ? ` (line ${det.lineNumber + 1})` : "";
      this.recordConsoleError(sid, `${firstLine}${loc}`);
    });
    this.on("Runtime.consoleAPICalled", (params, sid) => {
      if (params.type !== "error") return;
      const args = Array.isArray(params.args)
        ? (params.args as Array<{ value?: unknown; description?: string; type?: string }>)
        : [];
      const text = args
        .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type || ""))
        .filter(Boolean)
        .join(" ");
      // Package 16 Phase B: ignore benign missing favicon.ico 404 console errors
      if (/favicon\.ico/i.test(text) && /\b404\b/.test(text)) return;
      this.recordConsoleError(sid, text || "console.error");
    });
    this.on("Log.entryAdded", (params, sid) => {
      const entry = (params.entry ?? {}) as { level?: string; text?: string; url?: string };
      if (entry.level !== "error") return;
      // Package 16 Phase B: ignore benign missing /favicon.ico errors from browser log
      if (entry.url && /\/favicon\.ico(?:[?#]|$)/i.test(entry.url)) return;
      const msg = entry.text || "Browser log error";
      const src = entry.url ? ` (${entry.url.slice(0, 90)})` : "";
      this.recordConsoleError(sid, `${msg}${src}`);
    });
    this.on("Network.responseReceived", (params, sid) => {
      const resp = (params.response ?? {}) as { status?: number; url?: string; statusText?: string };
      const status = Number(resp.status ?? 0);
      const url = String(resp.url ?? "");
      if (status < 400) return;
      // Ignore benign missing /favicon.ico 404 on local dev servers
      if (status === 404 && /\/favicon\.ico(?:[?#]|$)/i.test(url)) return;
      const shortUrl = url.slice(0, 120);
      this.recordBucket(this.networkErrors, sid, `HTTP ${status}${resp.statusText ? " " + resp.statusText : ""} ${shortUrl}`);
    });
    this.on("Network.loadingFailed", (params, sid) => {
      if (params.canceled === true) return;
      const errText = String(params.errorText ?? "");
      if (!errText || /ERR_ABORTED/i.test(errText)) return;
      const type = String(params.type ?? "request");
      this.recordBucket(this.networkErrors, sid, `${errText} (${type})`);
    });
    this.on("Page.javascriptDialogOpening", (params, sid) => {
      const type = String(params.type ?? "alert");
      const message = String(params.message ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
      this.recordBucket(this.dialogs, sid, `${type}: "${message}"`, 10);
      // In our managed stealth browser, auto-handle blocking JS dialogs so
      // Runtime.evaluate / browser_snapshot never freeze waiting for modal input.
      if (this.owned && sid) {
        void this.send("Page.handleJavaScriptDialog", { accept: type === "alert" }, sid, 3000).catch(() => {});
      }
    });
    // Package 13 Phase A: proactively purge cached sessions when Chromium
    // detaches a session (e.g. cross-origin renderer swap on navigation) or
    // destroys a target, preventing stale "Session with given id not found."
    this.on("Target.detachedFromTarget", (params) => {
      if (typeof params.sessionId === "string") this.invalidateSession(params.sessionId);
      if (typeof params.targetId === "string") this.invalidateSession(params.targetId);
    });
    this.on("Target.targetDestroyed", (params) => {
      if (typeof params.targetId === "string") this.invalidateSession(params.targetId);
    });
  }

  getConsoleErrors(sessionId: string): string[] {
    return [...(this.consoleErrors.get(sessionId) ?? [])];
  }

  getNetworkErrors(sessionId: string): string[] {
    return [...(this.networkErrors.get(sessionId) ?? [])];
  }

  getDialogs(sessionId: string): string[] {
    return [...(this.dialogs.get(sessionId) ?? [])];
  }

  /** Attach (flatten) to a target and return its session id. Page domains
   *  are enabled once per session so navigate/screenshot/input just work. */
  async attach(targetId: string): Promise<string> {
    const known = this.sessions.get(targetId);
    if (known) return known;
    this.ensureErrorListeners();
    const res = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = res.sessionId;
    this.sessions.set(targetId, sessionId);
    this.consoleErrors.set(sessionId, []);
    this.networkErrors.set(sessionId, []);
    this.dialogs.set(sessionId, []);
    await this.send("Page.enable", {}, sessionId);
    await this.send("Runtime.enable", {}, sessionId);
    try { await this.send("Log.enable", {}, sessionId); } catch { /* best-effort across CDP builds */ }
    try { await this.send("Network.enable", {}, sessionId); } catch { /* best-effort across CDP builds */ }
    // STEALTH (browser upgrade request): inject before ANY page script runs,
    // on every future navigation of this tab — OWNED LAUNCHES ONLY (F12). A
    // connect-mode tab is the USER'S OWN page in their real Chrome; patching
    // its navigator/jsSinks is an integrity touch on their session that we
    // no longer make.
    if (this.owned) {
      try {
        await this.send("Page.addScriptToEvaluateOnNewDocument", { source: STEALTH_INIT_SCRIPT }, sessionId);
      } catch { /* older builds — launch flags still carry the main check */ }
    }
    // PINNED VIEWPORT override (owned launches only — a CONNECTED browser is
    // the user's real Chrome). Applied on EVERY attach and never cleared:
    // one fixed coordinate space for the user, the agent and the screencast.
    if (this.viewport.w > 0) {
      try {
        await this.send("Emulation.setDeviceMetricsOverride", {
          width: this.viewport.w, height: this.viewport.h, deviceScaleFactor: 1, mobile: false,
        }, sessionId);
      } catch { /* best-effort stealth */ }
    }
    return sessionId;
  }

  /** BLACK-FRAME FIX (2026-11-05 user report: google search results went
   *  black in the panel screencast): Page.startScreencast only emits on
   *  REPAINTS — a static page (google results) whose single post-navigation
   *  paint raced the screencast left the panel stuck on a pre-paint BLACK
   *  frame forever (animated pages like yahoo/ddg kept streaming). A tiny
   *  style blink forces a compositor frame right after every navigation. */
  async forcePaint(sessionId: string): Promise<void> {
    try {
      await this.eval(sessionId, "(()=>{const d=document.documentElement;d.style.opacity='0.99';requestAnimationFrame(()=>{requestAnimationFrame(()=>{d.style.opacity='';});});})();");
    } catch { /* repaint is best-effort */ }
  }

  /** PANEL TOOLBAR — history navigation + reload + device emulation. */
  async historyNav(sessionId: string, delta: -1 | 1): Promise<void> {
    // JS history API — reliable across builds (Page.navigateToHistoryEntry
    // needs an entryId lookup that varies); the screencast shows the result.
    await this.eval(sessionId, delta < 0 ? "history.back()" : "history.forward()");
    await sleep(700);
    await this.forcePaint(sessionId);
  }

  async reload(sessionId: string, ignoreCache = false): Promise<void> {
    // Package 15 Phase B: clear stale console/network/dialog buckets on reload
    // (mirroring navigate()) so fixed JS errors never persist after F5/hard reload.
    this.consoleErrors.set(sessionId, []);
    this.networkErrors.set(sessionId, []);
    this.dialogs.set(sessionId, []);
    try {
      await this.send("Page.reload", { ignoreCache }, sessionId);
    } catch {
      await this.eval(sessionId, "location.reload()");
    }
    await sleep(700);
    await this.forcePaint(sessionId);
  }

  /** DEVICE MODE (panel toolbar toggle): true human viewport emulation for a
   *  chosen class — "desktop" clears the override. */
  async setDeviceMetrics(
    sessionId: string,
    mode: "desktop" | "tablet" | "mobile",
  ): Promise<void> {
    if (mode === "desktop") {
      try { await this.send("Emulation.clearDeviceMetricsOverride", {}, sessionId); } catch { /* fine */ }
      return;
    }
    const dims = mode === "mobile" ? { w: 390, h: 844, mobile: true } : { w: 820, h: 1180, mobile: true };
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: dims.w, height: dims.h, deviceScaleFactor: 2, mobile: dims.mobile,
    }, sessionId);
  }

  /** Attach to the "current" page target — with SELF-HEAL: a closed window
   *  (Edge Startup-boost keeps the background process alive) leaves the
   *  debug server up with ZERO page targets; live that produced a whole
   *  "no page tabs open in the managed browser" storm. Open a tab instead. */
  async ensurePageSession(preferredTargetId?: string): Promise<{ sessionId: string; targetId: string }> {
    let pages = await this.targets();
    if (!pages.length) {
      const created = await this.newTab("about:blank");
      if (!created) throw new ToolError("no page tabs open and creating one failed");
      pages = await this.targets();
    }
    const target = preferredTargetId && pages.some((p) => p.targetId === preferredTargetId)
      ? pages.find((p) => p.targetId === preferredTargetId)!
      : pages[0];
    if (!target) throw new ToolError("no page tabs open and the new tab did not materialize");
    const sessionId = await this.attach(target.targetId);
    return { sessionId, targetId: target.targetId };
  }

  /** Execute a page operation with bounded ONE-SHOT stale-session self-heal.
   *  Uses an explicit `retried` boolean so a persistent detach/re-attach failure
   *  can NEVER loop infinitely: at most 1 invalidate + re-attach + retry. */
  async withSessionRetry<T>(
    preferredTargetId: string | undefined,
    operation: (sessionId: string, targetId: string) => Promise<T>,
  ): Promise<{ result: T; sessionId: string; targetId: string }> {
    let retried = false;
    let current = await this.ensurePageSession(preferredTargetId);
    for (;;) {
      try {
        const result = await operation(current.sessionId, current.targetId);
        return { result, sessionId: current.sessionId, targetId: current.targetId };
      } catch (err) {
        if (retried || !isStaleCdpSessionError(err)) throw err;
        retried = true;
        this.invalidateSession(current.targetId);
        this.invalidateSession(current.sessionId);
        try {
          current = await this.ensurePageSession(current.targetId);
        } catch (reattachErr) {
          const msg = reattachErr instanceof Error ? reattachErr.message : String(reattachErr);
          throw new ToolError(`CDP session detached and re-attach failed: ${msg}`);
        }
      }
    }
  }

  /* ── page operations ── */

  /** Navigate and wait for load (bounded — SPA pages that never fire load
   *  still resolve after the grace period with the real current URL).
   *  TRANSIENT NETWORK retry: flaky DNS/connections get ONE silent retry
   *  before the honest error (live: net::ERR_NAME_NOT_RESOLVED storms). */
  async navigate(sessionId: string, url: string, timeoutMs = 20_000): Promise<{ url: string; title: string }> {
    // F12: file:/data: are REFUSED — they render LOCAL/inline content the
    // snapshot then reads into model context (a local-file read path); the
    // workspace jail does not apply to the browser.
    if (!isNavigableUrl(url)) {
      throw new ToolError(`refused URL scheme: ${String(url).slice(0, 80)} — only http(s):// and about: pages are navigable (file:/data: would read local content into the model context)`);
    }
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const info = await this.tryNavigate(sessionId, url, timeoutMs);
        // BLACK-FRAME GUARD (live 07/11: google search → black panel): the
        // new page's paint races the screencast — force a compositor frame
        // right after the navigation settles, before the panel can stick.
        try { await this.forcePaint(sessionId); } catch { /* best-effort */ }
        return info;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        const isColdAbort = /ERR_ABORTED/.test(lastErr.message);
        const transient =
          isColdAbort ||
          /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_(TIMED_OUT|RESET|CLOSED)|ERR_TIMED_OUT|ERR_INTERNET_DISCONNECTED|ERR_EMPTY_RESPONSE/.test(
            lastErr.message,
          );
        if (attempt === 0 && transient) {
          await sleep(isColdAbort ? 400 : 1200);
          continue;
        }
        throw lastErr;
      }
    }
    throw lastErr ?? new ToolError("navigation failed");
  }

  private async tryNavigate(sessionId: string, url: string, timeoutMs: number): Promise<{ url: string; title: string }> {
    let off: { fn: null | (() => void) } = { fn: null };
    try {
      const loaded = new Promise<void>((resolve) => {
        off.fn = this.on("Page.loadEventFired", (_p, sid) => { if (sid === sessionId) resolve(); });
        setTimeout(resolve, timeoutMs); // grace: never hang on never-loading pages
      });
      this.consoleErrors.set(sessionId, []); // fresh error bucket for the new page
      this.networkErrors.set(sessionId, []);
      this.dialogs.set(sessionId, []);
      const res = await this.send<{ errorText?: string }>("Page.navigate", { url }, sessionId, timeoutMs);
      if (res.errorText) throw new ToolError(`navigation failed: ${res.errorText}`);
      await loaded;
      // ensure the DOMSnapshot domain is live for this session
      if (!this.snapshotEnabled.has(sessionId)) {
        await this.send("DOMSnapshot.enable", {}, sessionId);
        this.snapshotEnabled.add(sessionId);
      }
      const info = await this.pageInfo(sessionId);
      return info;
    } finally {
      off.fn?.();
    }
  }

  async pageInfo(sessionId: string): Promise<{ url: string; title: string }> {
    const res = await this.send<{ result?: { value?: Record<string, unknown> } }>(
      "Runtime.evaluate",
      { expression: "({url: location.href, title: document.title})", returnByValue: true },
      sessionId,
    );
    const v = res.result?.value ?? {};
    await sleep(500);
    await this.forcePaint(sessionId); // black-frame fix: static pages emit no further frames
    return { url: String(v.url ?? ""), title: String(v.title ?? "") };
  }

  /** Run a JS expression and return its by-value result. */
  async eval<T = unknown>(sessionId: string, expression: string): Promise<T> {
    const res = await this.send<{ result?: { value?: T } }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    return res.result?.value as T;
  }

  /** DOM snapshot → compact TEXT tree with [ref=N] on interactive elements
   *  + their click coordinates (the model never needs vision to act). */
  async captureDomSnapshot(sessionId: string): Promise<DomSnapshotResult> {
    if (!this.snapshotEnabled.has(sessionId)) {
      await this.send("DOMSnapshot.enable", {}, sessionId);
      this.snapshotEnabled.add(sessionId);
    }
    const snap = await this.send<{
      strings: string[];
      documents: Array<{
        nodes: {
          nodeName: number[];
          nodeValue: number[];
          backendNodeId: number[];
          attributes: number[][];
          parentIndex: number[];
          /** Edge's real payload: no childIndexes (derive from parentIndex);
           *  it ships these instead: */
          isClickable?: boolean[];
          inputValue?: number[] | { index?: number[]; value?: number[] };
          textValue?: number[] | { index?: number[]; value?: number[] };
        };
        layout: { nodeIndex: number[]; bounds: number[][] };
      }>;
    }>("DOMSnapshot.captureSnapshot", { computedStyles: [] }, sessionId, 25_000);

    // the snapshot is wrapped: { strings, documents: [{ nodes, layout }] }
    const doc0 = snap.documents?.[0];
    if (!doc0) throw new ToolError("DOMSnapshot returned no document");
    const S = snap.strings;
    const N = doc0.nodes;
    const L = doc0.layout;
    // Edge's real payload has NO childIndexes — children are derived from
    // parentIndex (index -1 = root). It DOES ship isClickable + inputValue,
    // both better signals than the spec fields.
    const childrenOf = (i: number): number[] => children[i] ?? EMPTY;
    const children: number[][] = [];
    for (let i = 0; i < N.nodeName.length; i++) {
      const p = N.parentIndex[i];
      if (p >= 0) (children[p] ??= []).push(i);
    }
    const EMPTY: number[] = [];
    const count = N.nodeName.length;
    const tag = (i: number) => (S[N.nodeName[i]] ?? "").toUpperCase();
    const attrs = (i: number): Record<string, string> => {
      const out: Record<string, string> = {};
      const a = N.attributes[i] ?? [];
      for (let k = 0; k + 1 < a.length; k += 2) out[S[a[k]] ?? ""] = S[a[k + 1]] ?? "";
      return out;
    };
    const valueOf = (i: number): string => {
      const v = N.nodeValue[i];
      return v >= 0 ? (S[v] ?? "").trim() : "";
    };
    const centers = new Map<number, { x: number; y: number }>();
    const sizes = new Map<number, { w: number; h: number }>();
    for (let li = 0; li < L.nodeIndex.length; li++) {
      const q = L.bounds[li];
      // real Edge shape: bounds entry = [x, y, width, height]
      if (Array.isArray(q) && q.length >= 4) {
        const nodeIdx = L.nodeIndex[li];
        const x = q[0] + q[2] / 2;
        const y = q[1] + q[3] / 2;
        if (Number.isFinite(x) && Number.isFinite(y)) {
          centers.set(nodeIdx, { x, y });
          sizes.set(nodeIdx, { w: q[2], h: q[3] });
        }
      }
    }

    const isInteractive = (i: number): boolean => {
      const t = tag(i);
      if (t === "#DOCUMENT" || t === "#TEXT") return false;
      if (Array.isArray(N.isClickable) && N.isClickable[i] === true) return true;
      if (INTERACTIVE_TAGS.has(t)) return true;
      const a = attrs(i);
      const role = (a.role ?? "").toLowerCase();
      if (INTERACTIVE_ROLES.has(role)) return true;
      if (a.contenteditable === "true" || a.contenteditable === "") return true;
      if (t && t.startsWith("#")) return false;
      return false;
    };
    // Package 16 Phase A: elements absent from layout (`!sizes.has(idx)`) when
    // layout data exists (`sizes.size > 0`) are `display: none` — skip them and
    // their entire hidden subtrees in BOTH `ownText()` and `render()` so hidden
    // modals never leak phantom text into `browser_snapshot`.
    const hasLayout = sizes.size > 0;
    const isHiddenElement = (idx: number): boolean => {
      const t = tag(idx);
      if (t === "#DOCUMENT" || t === "HTML" || t === "BODY" || t === "HEAD" || t === "#TEXT") return false;
      const sz = sizes.get(idx);
      if (sz && (sz.w === 0 || sz.h === 0)) return true;
      if (hasLayout && !sz) return true;
      return false;
    };
    // Package 20 Phase A: extract live DOM values for non-sensitive <input> and
    // <textarea> fields from CDP RareStringData (`nodes.inputValue` / `nodes.textValue`)
    // so the agent sees what it already typed, while preserving F12 protection on
    // passwords, hidden fields, secrets, API keys, and tokens.
    const liveValues = new Map<number, string>();
    const loadRareStrings = (field: number[] | { index?: number[]; value?: number[] } | undefined): void => {
      if (!field) return;
      if (Array.isArray(field)) {
        for (let idx = 0; idx < field.length; idx++) {
          const si = field[idx];
          if (typeof si === "number" && si >= 0 && S[si]) liveValues.set(idx, S[si]);
        }
      } else if (Array.isArray(field.index) && Array.isArray(field.value)) {
        for (let k = 0; k < field.index.length && k < field.value.length; k++) {
          const ni = field.index[k];
          const si = field.value[k];
          if (typeof si === "number" && si >= 0 && S[si]) liveValues.set(ni, S[si]);
        }
      }
    };
    loadRareStrings(N.textValue);
    loadRareStrings(N.inputValue);
    const SENSITIVE_FIELD_RE =
      /password|passwd|secret|token|api[_-]?key|auth[_-]?key|\botp\b|\b2fa\b|\btotp\b|\bcvv\b|\bcvc\b|\bssn\b/i;
    const isSensitiveField = (a: Record<string, string>): boolean => {
      const tp = (a.type ?? "").toLowerCase();
      if (tp === "password" || tp === "hidden") return true;
      const meta = [a.name, a.id, a.placeholder, a["aria-label"], a.autocomplete].filter(Boolean).join(" ");
      return SENSITIVE_FIELD_RE.test(meta);
    };
    const ownText = (i: number): string => {
      const parts: string[] = [];
      const walk = (n: number, depth: number) => {
        if (depth > 6 || parts.join("").length > 120) return;
        const t = tag(n);
        if (t === "#TEXT") {
          const v = valueOf(n);
          if (v) parts.push(v);
          return;
        }
        if (depth > 0 && isHiddenElement(n)) return;
        for (const c of childrenOf(n)) walk(c, depth + 1);
      };
      walk(i, 0);
      return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 90);
    };

    const refs = new Map<number, DomRef>();
    let refCounter = 0;
    const lines: string[] = [];
    let truncated = false;

    const render = (i: number, depth: number, skipChildren: Set<number> | null): void => {
      if (truncated || lines.length >= SNAPSHOT_LINE_CAP) { truncated = true; return; }
      const t = tag(i);
      if (t === "#TEXT") return; // text rides on its parent's line
      // zero-size or display:none (absent from layout) = invisible — skip subtree
      if (isHiddenElement(i)) return;
      if (t === "#DOCUMENT" || t === "HTML" || t === "HEAD") {
        for (const c of childrenOf(i)) render(c, depth, skipChildren);
        return;
      }
      const inter = isInteractive(i);
      const a = attrs(i);
      // iframes embed whole foreign documents (Google ads, widgets…) —
      // their subtrees flood the snapshot and bury the real results
      if (t === "IFRAME" || t === "OBJECT" || t === "EMBED") {
        lines.push(`${"  ".repeat(depth)}iframe (embedded document skipped)`);
        return;
      }
      let label = "";
      if (inter) {
        // Package 15 Phase A: NEVER print a phantom [ref=N] marker for hidden/
        // unlaid-out elements lacking centers.get(i) or past the 400-ref cap —
        // 100% of printed [N] markers must be valid clickable entries in `refs`.
        const c = centers.get(i);
        if (c && refs.size < 400) {
          // F12: SENSITIVE FIELDS — pre-filled values (passwords, 2FA codes,
          // API tokens in dev forms) NEVER enter the snapshot, in EITHER mode:
          // the field is identified by placeholder/aria-label/name only. The
          // model FILLS fields via browser_type; it never needs to READ them.
          const sensitive = t === "INPUT" || t === "TEXTAREA";
          label = ownText(i) || (sensitive ? "" : valueOf(i)) || a["aria-label"] || a.placeholder || (sensitive ? "" : a.value) || a.name || a.href || "";
          label = label.replace(/\s+/g, " ").trim().slice(0, 90);
          let refLine = `${"  ".repeat(depth)}[${refCounter}] ${t.toLowerCase()}${label ? ` "${label}"` : ""}`;
          if (a.href && t === "A") refLine += ` → ${a.href.slice(0, 80)}`;
          if (a.type && t === "INPUT") refLine += ` (${a.type})`;
          if ((t === "INPUT" || t === "TEXTAREA") && !isSensitiveField(a)) {
            const tp = (a.type ?? "").toLowerCase();
            if (tp !== "submit" && tp !== "button" && tp !== "reset" && tp !== "checkbox" && tp !== "radio" && tp !== "file") {
              const rawVal = liveValues.get(i) ?? "";
              const cleanVal = rawVal.replace(/\s+/g, " ").trim().slice(0, 80);
              if (cleanVal) refLine += ` value=${JSON.stringify(cleanVal)}`;
            }
          }
          refs.set(refCounter, {
            x: Math.round(c.x), y: Math.round(c.y),
            label: label || t.toLowerCase(),
            tag: t.toLowerCase(),
            href: t === "A" && a.href ? a.href : undefined,
          });
          lines.push(refLine);
          refCounter++;
        }
      } else {
        const text = ownText(i);
        const name = t === "#DOCUMENT" ? "document" : t.toLowerCase();
        const attrsNote = a.role ? ` role=${a.role}` : "";
        lines.push(`${"  ".repeat(depth)}${name}${attrsNote}${text && text.length > 3 && !["SCRIPT", "STYLE", "META", "LINK", "TITLE"].includes(t) ? `: ${text.slice(0, 80)}` : ""}`);
      }
      for (const c of childrenOf(i)) render(c, depth + (inter ? 1 : 0), skipChildren);
    };

    // find the document node
    let docIdx = -1;
    for (let i = 0; i < count; i++) if (tag(i) === "#DOCUMENT" && N.parentIndex[i] === -1) { docIdx = i; break; }
    const info = await this.pageInfo(sessionId);
    lines.push(`page: ${info.title || "(untitled)"} — ${info.url}`);
    if (docIdx >= 0) render(docIdx, 0, null);
    else lines.push("(empty snapshot)");

    let text = lines.join("\n");
    // CLICK MENU — inserted right under the header, BEFORE the tree: it is
    // the actionable part, and sitting at the top it survives truncation.
    // This is what stopped the live scroll-storms: results links are seen
    // immediately, no scrolling needed.
    if (refs.size) {
      const seen = new Set<string>();
      const menu: string[] = [];
      for (const [r, d] of refs) {
        if (!d.href || menu.length >= 40) continue;
        const key = d.href.replace(/#.*$/, "");
        if (seen.has(key)) continue;
        seen.add(key);
        menu.push(`[${r}] ${d.label.slice(0, 60) || "(link)"} → ${d.href.slice(0, 90)}`);
      }
      if (menu.length) {
        const firstBreak = text.indexOf("\n");
        const head = firstBreak >= 0 ? text.slice(0, firstBreak) : text;
        const rest = firstBreak >= 0 ? text.slice(firstBreak + 1) : "";
        text = head + "\n— CLICK MENU:\n" + menu.join("\n") + "\n— PAGE:\n" + rest;
      }
    }
    if (text.length > SNAPSHOT_CHAR_CAP) {
      text = text.slice(0, SNAPSHOT_CHAR_CAP) + "\n…(snapshot truncated — use browser_click on the CLICK MENU refs)";
      truncated = true;
    }
    return { text, refs, url: info.url, title: info.title, truncated };
  }

  /** Inspect rendered DOM health (images loaded/visible/hidden, blank body,
   *  horizontal overflow) + captured CDP JS/console/resource errors. */
  async captureDomHealth(sessionId: string): Promise<DomHealthReport> {
    const consoleErrors = this.getConsoleErrors(sessionId);
    const networkErrors = this.getNetworkErrors(sessionId);
    const dialogs = this.getDialogs(sessionId);
    // Package 20 Phase B: drain captured transient errors/dialogs once reported
    // by `captureDomHealth` so a single handled alert or 409 Conflict never
    // poisons all subsequent snapshots in the same session.
    this.consoleErrors.set(sessionId, []);
    this.networkErrors.set(sessionId, []);
    this.dialogs.set(sessionId, []);
    const fallback: DomHealthReport = {
      consoleErrors,
      networkErrors,
      dialogs,
      bodyTextLen: 1,
      totalImgs: 0,
      visibleImgs: 0,
      brokenImgs: [],
      hiddenImgs: 0,
      overflowPx: 0,
    };
    try {
      const data = await this.eval<Record<string, unknown>>(
        sessionId,
        `(() => {
          const body = document.body;
          const bodyTextLen = body ? (body.innerText || "").trim().length : 0;
          const imgs = Array.from(document.querySelectorAll("img"));
          let visibleImgs = 0;
          let hiddenImgs = 0;
          const brokenImgs = [];
          for (const img of imgs) {
            const st = window.getComputedStyle(img);
            const r = img.getBoundingClientRect();
            const isHidden = st.display === "none" || st.visibility === "hidden" || st.opacity === "0" || (r.width === 0 && r.height === 0);
            const isBroken = Boolean(img.getAttribute("src")) && img.complete && img.naturalWidth === 0;
            if (isBroken && brokenImgs.length < 10) {
              brokenImgs.push((img.getAttribute("src") || img.alt || "(img)").slice(0, 80));
            }
            if (isHidden) hiddenImgs++;
            else if (!isBroken) visibleImgs++;
          }
          const de = document.documentElement;
          const overflowPx = de ? Math.max(0, Math.round(de.scrollWidth - window.innerWidth)) : 0;
          return { bodyTextLen, totalImgs: imgs.length, visibleImgs, brokenImgs, hiddenImgs, overflowPx };
        })()`,
      );
      if (!data || typeof data !== "object") return fallback;
      return {
        consoleErrors,
        networkErrors,
        dialogs,
        bodyTextLen: Number(data.bodyTextLen ?? 0) || 0,
        totalImgs: Number(data.totalImgs ?? 0) || 0,
        visibleImgs: Number(data.visibleImgs ?? 0) || 0,
        brokenImgs: Array.isArray(data.brokenImgs) ? data.brokenImgs.map(String) : [],
        hiddenImgs: Number(data.hiddenImgs ?? 0) || 0,
        overflowPx: Number(data.overflowPx ?? 0) || 0,
      };
    } catch {
      return fallback;
    }
  }

  /** PNG screenshot of the tab; returns base64 (tools write the file). */
  async screenshot(sessionId: string, fullPage: boolean): Promise<{ base64: string }> {
    const res = await this.send<{ data?: string }>(
      "Page.captureScreenshot",
      fullPage ? { format: "png", captureBeyondViewport: true } : { format: "png" },
      sessionId,
      25_000,
    );
    if (!res.data) throw new ToolError("screenshot returned no image data");
    return { base64: res.data };
  }

  /* ── input ── */

  async hoverAt(sessionId: string, x: number, y: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sessionId, INPUT_SEND_MS);
  }

  /** Attach a local file to an `<input type="file">` at (x, y) via CDP DOM.setFileInputFiles. */
  async setFileInputAt(sessionId: string, x: number, y: number, filePath: string): Promise<void> {
    await this.send("DOM.enable", {}, sessionId, INPUT_SEND_MS);
    const loc = await this.send<{ backendNodeId?: number }>(
      "DOM.getNodeForLocation",
      { x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: false },
      sessionId,
      INPUT_SEND_MS,
    );
    if (!loc?.backendNodeId) {
      throw new ToolError(`no DOM element found at (${Math.round(x)},${Math.round(y)}) for file upload`);
    }
    await this.send(
      "DOM.setFileInputFiles",
      { backendNodeId: loc.backendNodeId, files: [filePath] },
      sessionId,
      INPUT_SEND_MS,
    );
  }

  async clickAt(sessionId: string, x: number, y: number, button = "left", clickCount = 1): Promise<void> {
    const btn = button === "right" ? "right" : button === "middle" ? "middle" : "left";
    for (let c = 0; c < clickCount; c++) {
      await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: btn, clickCount: c + 1 }, sessionId, INPUT_SEND_MS);
      await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: btn, clickCount: c + 1 }, sessionId, INPUT_SEND_MS);
      if (clickCount > 1) await sleep(60);
    }
  }

  async insertText(sessionId: string, text: string): Promise<void> {
    // chunk long text — CDP messages should stay well under the frame budget
    for (const chunk of chunks(text, 2000)) {
      await this.send("Input.insertText", { text: chunk }, sessionId, INPUT_SEND_MS);
    }
  }

  /** Wheel scroll with a JS fallback: input dispatch can stall on a busy or
   *  occluded renderer — window.scrollBy always lands. Returns which path. */
  async scrollAt(sessionId: string, x: number, y: number, direction: "up" | "down", amount: number): Promise<"wheel" | "js"> {
    const deltaY = direction === "down" ? 120 * amount : -120 * amount;
    try {
      await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }, sessionId, INPUT_SEND_MS);
      return "wheel";
    } catch {
      const sign = direction === "down" ? 1 : -1;
      await this.eval(sessionId, `window.scrollBy(0, ${sign * 120 * amount})`);
      return "js";
    }
  }

  /** Key chord like "Enter", "ctrl+s", "shift+Tab", "ArrowDown". */
  async pressKey(sessionId: string, chord: string): Promise<void> {
    const parts = chord.split("+").map((p) => p.trim()).filter(Boolean);
    let modifiers = 0; // Alt=1 Ctrl=2 Meta=4 Shift=8
    let key = "Enter";
    for (const p of parts) {
      const low = p.toLowerCase();
      if (low === "ctrl" || low === "control") { modifiers |= 2; continue; }
      if (low === "alt" || low === "option") { modifiers |= 1; continue; }
      if (low === "shift") { modifiers |= 8; continue; }
      if (low === "meta" || low === "win" || low === "cmd") { modifiers |= 4; continue; }
      key = p;
    }
    const mapped = mapKey(key);
    const base = { modifiers, key: mapped.key, code: mapped.code, windowsVirtualKeyCode: mapped.vk };
    if (mapped.text !== undefined) {
      await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: mapped.text, unmodifiedText: mapped.text }, sessionId, INPUT_SEND_MS);
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId, INPUT_SEND_MS);
      return;
    }
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base }, sessionId, INPUT_SEND_MS);
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId, INPUT_SEND_MS);
  }

  /* ── screencast (the in-app Browser side panel) ──
   * Page.startScreencast pushes JPEG frames on every repaint; each frame
   * MUST be acknowledged (Page.screencastFrameAck) or the stream stalls. */

  startScreencast(sessionId: string, onFrame: (base64Jpeg: string) => void): void {
    const off = this.on("Page.screencastFrame", (params, sid) => {
      if (sid !== sessionId) return;
      const data = params.data as string | undefined;
      const ackId = params.sessionId as number | undefined;
      if (typeof ackId === "number") {
        this.send("Page.screencastFrameAck", { sessionId: ackId }, sessionId).catch(() => { /* stream dying */ });
      }
      if (data) onFrame(data);
    });
    this.screencastOff = () => {
      off();
      this.send("Page.stopScreencast", {}, sessionId).catch(() => { /* already stopped */ });
    };
    // COORDINATE-EXACT SCREENCAST (2026-11-05 panel fix): the frame MUST be
    // 1:1 with the real viewport — a 1280 cap on a 1600-wide viewport scaled
    // every user click to 0.8× its position (the Google-search-box bug).
    this.send("Page.startScreencast", {
      format: "jpeg", quality: 55,
      maxWidth: this.viewport.w || 1280,
      maxHeight: this.viewport.h || 900,
      everyNthFrame: 1,
    }, sessionId)
      .catch(() => { /* caller sees no frames and shows the hint */ });
  }

  stopScreencast(): void {
    const off = this.screencastOff;
    this.screencastOff = null;
    off?.();
  }
}

/* ── helpers ── */

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Read DevToolsActivePort (line 1 = port, line 2 = browser ws path). */
function readPortFile(portFile: string): { port: number; wsPath: string } | null {
  try {
    if (!fs.existsSync(portFile)) return null;
    const lines = fs.readFileSync(portFile, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    const port = parseInt(lines[0] ?? "", 10);
    if (!port) return null;
    return { port, wsPath: lines[1] ?? "/devtools/browser" };
  } catch {
    return null;
  }
}

/** The REAL readiness signal: /json/version answering with a browser ws URL.
 *  The DevToolsActivePort file alone can be stale (left by a killed run). */
async function probeHttp(port: number): Promise<{ wsUrl: string } | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal });
    clearTimeout(timer);
    const j = (await res.json()) as { webSocketDebuggerUrl?: string };
    return j.webSocketDebuggerUrl ? { wsUrl: j.webSocketDebuggerUrl } : null;
  } catch {
    return null;
  }
}

function readModeMarker(profileDir: string): string | null {
  try {
    return fs.readFileSync(path.join(profileDir, ".canagent-managed-mode"), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** Politely close a leftover browser instance whose window mode conflicts
 *  with the request (Browser.close over its own debug socket). */
async function retireInstance(wsUrl: string): Promise<void> {
  try {
    const WS = WebSocketCtor!;
    await new Promise<void>((resolve) => {
      const ws = new WS(wsUrl);
      ws.addEventListener("open", () => {
        try { ws.send(JSON.stringify({ id: 1, method: "Browser.close", params: {} })); } catch { /* best effort */ }
        setTimeout(() => { try { ws.close(); } catch { /* gone */ } resolve(); }, 600);
      });
      ws.addEventListener("error", () => resolve());
      setTimeout(() => resolve(), 3000);
    });
    await sleep(700);
  } catch { /* best effort */ }
}

function chunks(s: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}

const SPECIAL_KEYS: Record<string, { key: string; code: string; vk: number }> = {
  enter: { key: "Enter", code: "Enter", vk: 13 },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  esc: { key: "Escape", code: "Escape", vk: 27 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  del: { key: "Delete", code: "Delete", vk: 46 },
  space: { key: " ", code: "Space", vk: 32 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
};

function mapKey(raw: string): { key: string; code: string; vk: number; text?: string } {
  const low = raw.toLowerCase();
  const special = SPECIAL_KEYS[low];
  if (special) return { ...special, text: special.vk === 13 ? "\r" : special.vk === 9 ? "\t" : special.vk === 32 ? " " : undefined };
  if (/^f([1-9]|1[0-2])$/.test(low)) {
    const vk = 111 + parseInt(low.slice(1), 10);
    return { key: raw, code: raw, vk };
  }
  if (raw.length === 1) {
    const upper = raw.toUpperCase();
    const vk = upper.charCodeAt(0);
    const isWordChar = /[a-z0-9]/i.test(raw);
    // printable chars ride as text so inputs receive them; ctrl-combos stay textless
    return { key: raw, code: isWordChar ? `Key${upper}` : raw, vk, text: raw };
  }
  return { key: raw, code: raw, vk: 0 };
}
