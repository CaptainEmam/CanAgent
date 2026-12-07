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
import { ensureHiddenDirSync } from "../../util/hiddenDir";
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

/** Package 13 Phase A: run a page operation through CdpBrowser.withSessionRetry
 *  so a stale/detached CDP session self-heals once transparently. */
async function withPageSession<T>(
  opts: BrowserToolOpts,
  op: (b: CdpBrowser, sessionId: string, targetId: string) => Promise<T>,
): Promise<{ result: T; b: CdpBrowser; sessionId: string; targetId: string }> {
  const b = await ensureBrowser(opts);
  const out = await b.withSessionRetry(currentTargetId ?? undefined, (sid, tid) => op(b, sid, tid));
  currentTargetId = out.targetId;
  return { ...out, b };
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
      const { result: info } = await withPageSession(opts, (b, sessionId) => b.navigate(sessionId, url));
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
      const { result: { snap, health }, targetId } = await withPageSession(opts, async (b, sessionId) => {
        const snap = await b.captureDomSnapshot(sessionId);
        const health = await b.captureDomHealth(sessionId);
        return { snap, health };
      });
      refs = snap.refs;
      refsTargetId = targetId;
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
        "[browser plugin] Click (or hover with hover=true) the interactive element marked [ref=N] in the LAST browser_snapshot of this tab " +
        "(its real screen position receives a genuine mouse event). Re-snapshot afterwards to see the result. " +
        "OVERLAYS/DIALOGS: if clicks keep landing on a popup/dialog layer (cookie banner, promo dialog, visual-search " +
        "popup), press Escape first (browser_key {key:'Escape'}) or click its [ref] close button — never keep clicking through it.",
      parameters: {
        ref: "the [ref=N] number from the last browser_snapshot (required)",
        hover: "true to hover without clicking (triggers CSS menus/tooltips, optional)",
      },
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
      const r = refs.get(n)!;
      if (args.hover === true) {
        await withPageSession(opts, (b, sessionId) => b.hoverAt(sessionId, r.x, r.y));
        return { output: `hovered [${n}] "${r.label.slice(0, 60)}" — run browser_snapshot to observe the result.` };
      }
      const { result: clickRes } = await withPageSession(opts, async (b, sessionId) => {
        const hitInfo = await b.eval<{ occluded: boolean; hitDesc: string; width: number; height: number }>(
          sessionId,
          `((x,y,expectedTag)=>{const raw=document.elementFromPoint(x,y);if(!raw)return {occluded:false,hitDesc:'',width:0,height:0};const exp=(expectedTag||'').toLowerCase();const isInter=exp==='input'||exp==='textarea'||exp==='select'||exp==='button'||exp==='a';if(!isInter)return {occluded:false,hitDesc:'',width:0,height:0};const rawTag=(raw.tagName||'').toLowerCase();const direct=rawTag===exp||(typeof raw.closest==='function'&&!!raw.closest(exp));const lbl=raw instanceof HTMLLabelElement?raw:(typeof raw.closest==='function'?raw.closest('label'):null);const viaLbl=!!(lbl&&lbl.control&&(lbl.control.tagName||'').toLowerCase()===exp);if(direct||viaLbl)return {occluded:false,hitDesc:'',width:0,height:0};const el=(typeof raw.closest==='function'&&raw.closest('svg'))||raw;const tag=(el.tagName||'unknown').toLowerCase();const id=el.id?'#'+el.id:'';const cr=typeof el.className==='string'?el.className:(el.className&&typeof el.className.baseVal==='string'?el.className.baseVal:'');const cls=cr.trim()?'.'+cr.trim().split(/\\s+/).slice(0,2).join('.'):'';const rc=el.getBoundingClientRect?el.getBoundingClientRect():{width:0,height:0};return {occluded:true,hitDesc:tag+id+cls,width:Math.round(rc.width),height:Math.round(rc.height)};})(${Math.round(r.x)},${Math.round(r.y)},${JSON.stringify(r.tag ?? "")})`,
        );
        if (hitInfo?.occluded) return hitInfo;
        await b.clickAt(sessionId, r.x, r.y);
        return { occluded: false, hitDesc: "", width: 0, height: 0 };
      });
      if (clickRes?.occluded) {
        return {
          output: `ERROR: click on [${n}] <${r.tag || "element"}> "${r.label.slice(0, 60)}" was intercepted by <${clickRes.hitDesc}> (${clickRes.width}x${clickRes.height}px) at (${Math.round(r.x)},${Math.round(r.y)}). An overlapping element (such as an unstyled SVG, fixed header, or modal overlay) is covering this target — inspect CSS/layout or take a browser_screenshot.`,
        };
      }
      return { output: `clicked [${n}] "${r.label.slice(0, 60)}" — run browser_snapshot to observe the result.` };
    },
  });

  tools.push({
    spec: {
      name: "browser_type",
      description:
        "[browser plugin] Type text into the page, pick a <select> dropdown option (select=true), or attach a workspace " +
        "file to an <input type=\"file\"> (file_path). Optionally click element [ref=N] first to focus it " +
        "(recommended for inputs). Set submit=true to press Enter after typing.",
      parameters: {
        text: "text to type (pass empty string \"\" to clear the input), or option value/label when select=true (optional when file_path or clear=true is set)",
        ref: "[ref=N] of the target input/select/file element (optional)",
        clear: "true to clear the input field without typing new text (optional; equivalent to text=\"\")",
        submit: "true to press Enter after typing (optional)",
        append: "true to append to existing input value instead of clearing the field first (optional; default false)",
        select: "true to choose a matching <option> inside the <select> at [ref=N] (optional)",
        file_path: "workspace-relative or absolute path inside the workspace to upload into an <input type=\"file\"> at [ref=N] (optional)",
      },
      needsPermission: "browser",
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };

      const n = Number(args.ref);
      const hasRef = args.ref !== undefined && args.ref !== null && String(args.ref).trim() !== "";
      if (hasRef && (!Number.isInteger(n) || !refs.has(n) || refsTargetId !== currentTargetId)) {
        return { output: "ERROR: unknown or stale ref — take a fresh browser_snapshot first." };
      }

      // File upload path (jailed strictly inside workspace — zero arbitrary-file exfil)
      if (typeof args.file_path === "string" && args.file_path.trim()) {
        if (!hasRef) {
          return { output: "ERROR: browser_type file_path requires {\"ref\":N} pointing to the <input type=\"file\"> element." };
        }
        const wsRoot = path.resolve(opts.workspace());
        const resolved = path.resolve(wsRoot, args.file_path.trim());
        const rel = path.relative(wsRoot, resolved);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          return { output: "ERROR: file_path must resolve inside the workspace directory (path escape refused)." };
        }
        if (!fs.existsSync(resolved)) {
          return { output: `ERROR: file_path does not exist: ${resolved}` };
        }
        const r = refs.get(n)!;
        await withPageSession(opts, (b, sessionId) => b.setFileInputAt(sessionId, r.x, r.y, resolved));
        return { output: `attached file "${path.basename(resolved)}" to [${n}] — run browser_snapshot to observe.` };
      }

      const wantClearOnly = args.clear === true || args.clear === "true" || args.text === "";
      const hasTextArg = args.text !== undefined && args.text !== null;
      const text = hasTextArg ? String(args.text) : "";
      if (!wantClearOnly && !text) {
        return { output: "ERROR: browser_type needs {\"text\":\"…\"} (pass text:\"\" or clear:true to clear an input, or {\"file_path\":\"…\",\"ref\":N})" };
      }

      // Dropdown selection (<select>)
      if (args.select === true) {
        if (!hasRef) return { output: "ERROR: browser_type select=true requires {\"ref\":N} of the <select> element." };
        const r = refs.get(n)!;
        const { result: chosen } = await withPageSession(opts, (b, sessionId) =>
          b.eval<string>(
            sessionId,
            `((x,y,val)=>{const el=document.elementFromPoint(x,y);const sel=el&&el.closest('select');if(!sel)return 'ERR:no-select';const low=String(val).toLowerCase();const opt=Array.from(sel.options).find(o=>o.value.toLowerCase()===low||o.text.trim().toLowerCase()===low||o.text.trim().toLowerCase().includes(low));if(!opt)return 'ERR:no-option';sel.value=opt.value;sel.dispatchEvent(new Event('input',{bubbles:true}));sel.dispatchEvent(new Event('change',{bubbles:true}));return 'OK:'+opt.text.trim();})(${Math.round(r.x)},${Math.round(r.y)},${JSON.stringify(text)})`,
          ),
        );
        if (String(chosen).startsWith("ERR:")) {
          return { output: `ERROR: could not select "${text}" on [${n}] (${chosen}).` };
        }
        return { output: `selected "${String(chosen).slice(3)}" on [${n}] — run browser_snapshot to observe.` };
      }

      const append = args.append === true || args.append === "true";
      const submit = args.submit === true || args.submit === "true";
      const { result: typeInfo } = await withPageSession(opts, async (b, sessionId) => {
        if (hasRef) {
          const r = refs.get(n)!;
          await b.clickAt(sessionId, r.x, r.y);
          // Deep RCA Phase 3B: if clicking (r.x, r.y) landed on a <label> or
          // slightly outside an editable control (or activeElement stayed BODY),
          // resolve the element at (r.x, r.y) and explicitly focus its control.
          await b.eval(
            sessionId,
            `((x,y)=>{const isEd=(e)=>!!e&&((e instanceof HTMLInputElement&&!/^(hidden|submit|button|reset|checkbox|radio|file)$/i.test(e.type||''))||e instanceof HTMLTextAreaElement||e.isContentEditable);if(isEd(document.activeElement))return;const hit=document.elementFromPoint(x,y);if(!hit)return;const target=hit instanceof HTMLLabelElement&&hit.control?hit.control:hit.closest('input,textarea,[contenteditable="true"]')||hit;if(isEd(target)){target.scrollIntoView?.({block:'center',inline:'nearest'});target.focus();}})(${Math.round(r.x)},${Math.round(r.y)})`,
          );
        } else {
          // Deep RCA Phase 3B: when no ref is given, PRESERVE an already-focused
          // editable element (e.g. from a preceding browser_click {ref:N})!
          // Only fall back to focusing the page's first text field if nothing
          // editable is currently focused (fresh tab navigate -> type -> Enter).
          await b.eval(
            sessionId,
            "(()=>{const isEd=(e)=>!!e&&((e instanceof HTMLInputElement&&!/^(hidden|submit|button|reset|checkbox|radio|file)$/i.test(e.type||''))||e instanceof HTMLTextAreaElement||e.isContentEditable);if(isEd(document.activeElement))return;const i=document.querySelector('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea,[contenteditable=\"true\"]');if(i)i.focus();})()",
          );
        }
        // Package 18 Phase C: clear pre-filled inputs (e.g. <input type="number" value="1">)
        // before typing by default so typing "3" produces "3" instead of "13".
        // Pass append=true to keep existing text and append at the cursor.
        if (!append || wantClearOnly) {
          await b.eval(
            sessionId,
            "(()=>{const el=document.activeElement;if(!el)return;if(el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement){const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const desc=Object.getOwnPropertyDescriptor(proto,'value');if(desc&&desc.set)desc.set.call(el,'');else el.value='';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}else if(el.isContentEditable){document.execCommand('selectAll',false);document.execCommand('delete',false);}})()",
          );
        }
        if (text.length > 0) await b.insertText(sessionId, text);
        // Read back the real active element & resulting value (F12-redacted for
        // sensitive fields) BEFORE optional Enter/submit clears or navigates the form.
        const info = await b.eval<{
          editable: boolean;
          tag: string;
          desc: string;
          sensitive: boolean;
          value: string;
          hitDesc: string;
          hitW: number;
          hitH: number;
        }>(
          sessionId,
          `((rx,ry)=>{const el=document.activeElement;const hitRaw=rx!==null&&ry!==null?document.elementFromPoint(rx,ry):null;const hitEl=hitRaw&&typeof hitRaw.closest==='function'?(hitRaw.closest('svg')||hitRaw):hitRaw;let hitDesc='',hitW=0,hitH=0;if(hitEl){const ht=(hitEl.tagName||'unknown').toLowerCase();const hid=hitEl.id?'#'+hitEl.id:'';const hcr=typeof hitEl.className==='string'?hitEl.className:(hitEl.className&&typeof hitEl.className.baseVal==='string'?hitEl.className.baseVal:'');const hcls=hcr.trim()?'.'+hcr.trim().split(/\\s+/).slice(0,2).join('.'):'';const hrc=hitEl.getBoundingClientRect?hitEl.getBoundingClientRect():{width:0,height:0};hitDesc=ht+hid+hcls;hitW=Math.round(hrc.width);hitH=Math.round(hrc.height);}if(!el)return {editable:false,tag:'none',desc:'none',sensitive:false,value:'',hitDesc,hitW,hitH};const tag=(el.tagName||'').toLowerCase();const isEd=(el instanceof HTMLInputElement&&!/^(hidden|submit|button|reset|checkbox|radio|file)$/i.test(el.type||''))||el instanceof HTMLTextAreaElement||!!el.isContentEditable;const id=el.id?'#'+el.id:'';const nm=!id&&el.getAttribute?.('name')?'[name='+el.getAttribute('name')+']':'';const desc=tag+id+nm;const tp=(el.getAttribute?.('type')||'').toLowerCase();const meta=[el.getAttribute?.('name'),el.id,el.getAttribute?.('placeholder'),el.getAttribute?.('aria-label'),el.getAttribute?.('autocomplete')].filter(Boolean).join(' ');const sensitive=tp==='password'||tp==='hidden'||/password|passwd|secret|token|api[_-]?key|auth[_-]?key|\\botp\\b|\\b2fa\\b|\\btotp\\b|\\bcvv\\b|\\bcvc\\b|\\bssn\\b/i.test(meta);let val='';if(isEd&&!sensitive){val=(el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement)?String(el.value??''):String(el.textContent??'').trim();}return {editable:isEd,tag,desc,sensitive,value:val.slice(0,120),hitDesc,hitW,hitH};})(${hasRef ? Math.round(refs.get(n)!.x) : "null"},${hasRef ? Math.round(refs.get(n)!.y) : "null"})`,
        );
        if (submit && info?.editable) await b.pressKey(sessionId, "Enter");
        return info;
      });
      if (typeInfo && !typeInfo.editable) {
        if (hasRef && typeInfo.hitDesc) {
          const r = refs.get(n)!;
          return {
            output: `ERROR: could not focus [${n}] to type — click at (${Math.round(r.x)},${Math.round(r.y)}) was intercepted by <${typeInfo.hitDesc}> (${typeInfo.hitW}x${typeInfo.hitH}px), leaving activeElement=<${typeInfo.tag}>. Check CSS sizing/z-index/overlays covering this input (e.g. an unstyled SVG or modal overlay) and inspect with browser_screenshot.`,
          };
        }
        return {
          output: `ERROR: could not type ${text.length} chars${submit ? " + Enter" : ""} — activeElement was <${typeInfo.tag}> (not an editable input/textarea). Call browser_snapshot and pass the input's [ref=N].`,
        };
      }
      if (typeInfo?.editable) {
        const valNote = typeInfo.sensitive
          ? " (value redacted)"
          : ` (value=${JSON.stringify(typeInfo.value)})`;
        if (text.length === 0) {
          return {
            output: `cleared ${typeInfo.desc}${valNote}${submit ? " + Enter" : ""}.`,
          };
        }
        return {
          output: `typed ${text.length} chars into ${typeInfo.desc}${valNote}${submit ? " + Enter" : ""}.`,
        };
      }
      return { output: text.length === 0 ? `cleared input${submit ? " + Enter" : ""}.` : `typed ${text.length} chars${submit ? " + Enter" : ""}.` };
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
      // Package 15 Phase B: headless Chromium over CDP ignores raw F5 / ctrl+r /
      // ctrl+shift+r Input.dispatchKeyEvent — translate reload shortcuts to real
      // CDP Page.reload (which also clears stale DOM health error buckets).
      const normKey = key.toLowerCase().replace(/\s+/g, "");
      if (normKey === "f5" || normKey === "ctrl+r" || normKey === "control+r") {
        await withPageSession(opts, (b, sessionId) => b.reload(sessionId, false));
        return { output: `reloaded page (${key}) — run browser_snapshot to observe.` };
      }
      if (
        normKey === "ctrl+shift+r" ||
        normKey === "shift+ctrl+r" ||
        normKey === "control+shift+r" ||
        normKey === "ctrl+f5" ||
        normKey === "shift+f5"
      ) {
        await withPageSession(opts, (b, sessionId) => b.reload(sessionId, true));
        return { output: `reloaded page (${key}, cache bypassed) — run browser_snapshot to observe.` };
      }
      await withPageSession(opts, (b, sessionId) => b.pressKey(sessionId, key));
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
      const { result: via } = await withPageSession(opts, async (b, sessionId) => {
        const vp = await b.eval<{ w?: number; h?: number }>(
          sessionId,
          "({w: Math.round(window.innerWidth/2), h: Math.round(window.innerHeight/2)})",
        );
        return b.scrollAt(sessionId, vp?.w ?? 640, vp?.h ?? 400, direction, amount);
      });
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
      const { result: img } = await withPageSession(opts, (b, sessionId) => b.screenshot(sessionId, args.fullPage === true));
      const buf = Buffer.from(img.base64, "base64");
      const dir = path.join(opts.workspace(), ".canagent", "screenshots");
      ensureHiddenDirSync(dir);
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

  tools.push({
    spec: {
      name: "browser_assert",
      description:
        "[browser plugin] Wait (optional wait_ms up to 10000ms) and assert real page state without arbitrary JS eval: " +
        "visible text presence/absence, URL substring, or element existence/visibility/enabled/value by CSS selector or [ref=N]. " +
        "Returns ASSERT PASS or ASSERT FAIL and feeds the Evidence Card.",
      parameters: {
        text: "substring expected in visible document.body.innerText (optional)",
        absent_text: "substring that MUST NOT appear in visible body text (optional)",
        url_includes: "substring expected in location.href (optional)",
        selector: "CSS selector of target element to check (optional)",
        ref: "[ref=N] from last browser_snapshot to check by coordinates (optional)",
        value: "expected input .value or element textContent substring (optional, requires selector or ref)",
        visible: "true or false — assert target element visibility (optional, requires selector or ref)",
        enabled: "true or false — assert target element is enabled/not disabled (optional, requires selector or ref)",
        wait_ms: "ms to poll until assertions pass before failing (optional, default 0, max 10000)",
      },
    },
    run: async (args, ctx): Promise<ToolResult> => {
      const denied = await connectGate(opts, ctx);
      if (denied) return { output: denied };

      const text = typeof args.text === "string" && args.text ? args.text : undefined;
      const absentText = typeof args.absent_text === "string" && args.absent_text ? args.absent_text : undefined;
      const urlIncludes = typeof args.url_includes === "string" && args.url_includes ? args.url_includes : undefined;
      const selector = typeof args.selector === "string" && args.selector.trim() ? args.selector.trim() : undefined;
      const hasRef = args.ref !== undefined && args.ref !== null && String(args.ref).trim() !== "";
      const refNum = hasRef ? Number(args.ref) : NaN;
      const value = typeof args.value === "string" ? args.value : undefined;
      const visible = typeof args.visible === "boolean" ? args.visible : undefined;
      const enabled = typeof args.enabled === "boolean" ? args.enabled : undefined;

      if (!text && !absentText && !urlIncludes && !selector && !hasRef) {
        return {
          output: "ERROR: browser_assert needs at least one assertion (text, absent_text, url_includes, selector, or ref).",
        };
      }
      if (hasRef && (!Number.isInteger(refNum) || !refs.has(refNum) || refsTargetId !== currentTargetId)) {
        return { output: "ERROR: unknown or stale ref — take a fresh browser_snapshot first." };
      }
      const refPt = hasRef ? refs.get(refNum)! : null;
      const waitMs = Math.max(0, Math.min(10_000, Number(args.wait_ms) || 0));

      const probeOnce = async (): Promise<{ ok: boolean; failures: string[]; passed: string[] }> => {
        const payload = JSON.stringify({
          text,
          absentText,
          urlIncludes,
          selector,
          refX: refPt ? Math.round(refPt.x) : null,
          refY: refPt ? Math.round(refPt.y) : null,
          value,
          visible,
          enabled,
        });
        const { result: res } = await withPageSession(opts, (b, sessionId) =>
          b.eval<{ ok?: boolean; failures?: string[]; passed?: string[] }>(
            sessionId,
            `((q) => {
            const failures = [];
            const passed = [];
            const bodyText = document.body ? (document.body.innerText || "") : "";
            if (q.text !== undefined) {
              if (bodyText.includes(q.text)) passed.push('text contains ' + JSON.stringify(q.text));
              else failures.push('expected visible text ' + JSON.stringify(q.text) + ' not found');
            }
            if (q.absentText !== undefined) {
              if (!bodyText.includes(q.absentText)) passed.push('text absent ' + JSON.stringify(q.absentText));
              else failures.push('unexpected text ' + JSON.stringify(q.absentText) + ' is present');
            }
            if (q.urlIncludes !== undefined) {
              if (location.href.includes(q.urlIncludes)) passed.push('url includes ' + JSON.stringify(q.urlIncludes));
              else failures.push('url ' + JSON.stringify(location.href) + ' does not include ' + JSON.stringify(q.urlIncludes));
            }
            if (q.selector !== undefined || q.refX !== null) {
              let el = null;
              try {
                el = q.selector !== undefined ? document.querySelector(q.selector) : document.elementFromPoint(q.refX, q.refY);
              } catch (e) {
                failures.push('invalid selector: ' + String(e && e.message || e));
                return { ok: false, failures, passed };
              }
              if (!el) {
                if (q.visible === false) {
                  passed.push('element not present (visible=false)');
                } else {
                  failures.push('target element not found (' + (q.selector || ('ref@' + q.refX + ',' + q.refY)) + ')');
                }
              } else {
                passed.push('element found');
                const st = window.getComputedStyle(el);
                const r = el.getBoundingClientRect();
                const isVis = st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0' && (r.width > 0 || r.height > 0);
                if (q.visible !== undefined) {
                  if (isVis === q.visible) passed.push('visible=' + isVis);
                  else failures.push('expected visible=' + q.visible + ', got ' + isVis);
                }
                const isEn = !el.disabled && el.getAttribute('aria-disabled') !== 'true';
                if (q.enabled !== undefined) {
                  if (isEn === q.enabled) passed.push('enabled=' + isEn);
                  else failures.push('expected enabled=' + q.enabled + ', got ' + isEn);
                }
                if (q.value !== undefined) {
                  const actual = ('value' in el && el.value !== undefined) ? String(el.value) : (el.textContent || '').trim();
                  if (actual.includes(q.value)) passed.push('value matches ' + JSON.stringify(q.value));
                  else failures.push('expected value ' + JSON.stringify(q.value) + ', got ' + JSON.stringify(actual.slice(0, 100)));
                }
              }
            }
            return { ok: failures.length === 0, failures, passed };
          })(${payload})`,
          ),
        );
        return {
          ok: res?.ok === true,
          failures: Array.isArray(res?.failures) ? res.failures.map(String) : ["assertion evaluation returned empty result"],
          passed: Array.isArray(res?.passed) ? res.passed.map(String) : [],
        };
      };

      const deadline = Date.now() + waitMs;
      let last = await probeOnce();
      while (!last.ok && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
        last = await probeOnce();
      }
      if (last.ok) {
        const line = `ASSERT PASS: ${last.passed.join("; ")}`;
        return { output: line, meta: { outputPreview: line, domHealthOk: true } };
      }
      const line = `ASSERT FAIL: ${last.failures.join("; ")}`;
      return { output: line, meta: { outputPreview: line, domHealthOk: false } };
    },
  });

  return tools;
}

/** Kill the managed browser (process exit / explicit shutdown). */
export function shutdownBrowser(): void {
  try { browser?.kill(); } catch { /* exit path */ }
  browser = null;
  currentTargetId = null;
  refsTargetId = null;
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
