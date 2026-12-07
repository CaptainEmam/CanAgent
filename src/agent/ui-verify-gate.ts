/* ═══════════════════════════════════════════════════════════════════════════
 * CanAgent — Two-Tier Automated UI / GUI / Web E2E Verification Gate
 * (Session 2 RCA 2026-11-30):
 * Unit tests passing (Tier 1) NEVER prove that a Desktop GUI or Web UI app
 * actually launches, renders without invalid widget kwargs / JS console errors,
 * and responds to real user interaction.
 *
 * This pure, unit-testable module owns:
 *   1) Deterministic app-surface detection from files mutated in THIS turn
 *      (`desktop-gui` | `web-ui` | `none`) — zero overhead on non-UI tasks.
 *   2) Per-turn Tier-2 live automation progress tracking (`launch → inspect →
 *      interact → clean log/DOM health`) with strict invalidation on any
 *      subsequent app-code edit.
 *   3) Graceful plugin-aware fallback when `computer` or `browser` plugins
 *      are disabled in Settings (never deadlocks demanding an unavailable tool).
 * Author: CanAgent
 * ═══════════════════════════════════════════════════════════════════════════ */
import fs from "node:fs";
import path from "node:path";
import type { ParsedToolCall } from "./toolparse";
import { exitOk, PYTHON_LOCAL_HTTP_RE, verificationOutputOk } from "./evidence";

export type AppUiSurface = "none" | "desktop-gui" | "web-ui";

export interface DetectedUiApp {
  surface: AppUiSurface;
  /** Workspace-relative path of the primary UI entry file, or "" when none. */
  entryFile: string;
}

export interface UiE2EProgress {
  launched: boolean;
  inspected: boolean;
  interacted: boolean;
  logClean: boolean;
  closed: boolean;
  fallbackVerified: boolean;
}

export interface UiObserveOpts {
  surface: AppUiSurface;
  entryFile: string;
  hasComputerPlugin: boolean;
  hasBrowserPlugin: boolean;
  cwd?: string;
}

const TEST_OR_HELPER_RE =
  /(?:^|\/)(?:tests?|__tests__|spec)\/|(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.py|conftest\.py|dom_test\.[^/]+|runtests\.py|[^/]+\.(?:test|spec)\.[^/]+|_(?:diag|tmp|temp|check|probe|gen|scratch|verify_tmp)[^/]*\.[^/]+)$/i;

const DESKTOP_GUI_PY_RE =
  /(?:^\s*(?:import|from)\s+(?:customtkinter|tkinter|PyQt[56]|PySide[26]|wx|kivy|flet|dearpygui|ttkbootstrap)\b|\bctk\.CTk\b|\btk\.Tk\s*\(|\bQApplication\s*\(|\bft\.app\s*\(|\bpygame\.display\.set_mode\s*\()/m;

const DESKTOP_GUI_JS_RE = /\bnew\s+BrowserWindow\s*\(|\brequire\s*\(\s*["']electron["']\s*\)/;

const WEB_HTML_CONTENT_RE = /<!doctype\s+html|<html[\s>]|<body[\s>]|<div[\s>]|<script[\s>]/i;
const WEB_TEMPLATE_APP_RE = /\b(?:render_template|HTMLResponse|Jinja2Templates)\b|res\.sendFile\s*\([^)]*\.html/i;

const GUI_CRASH_RE =
  /^(?:ERROR:|FAIL)/i;
const GUI_TRACEBACK_RE =
  /exited early|Traceback \(most recent call last\):|\b(?:TclError|ValueError|TypeError|SyntaxError|ModuleNotFoundError|ImportError|AttributeError|NameError|KeyError|RuntimeError)\s*:/i;

const LOCAL_BROWSER_URL_RE = /(?:^|[\s"'=])(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?|file:\/\/)/i;
const LOCAL_CURL_HTTP_RE = /\b(?:curl|iwr|Invoke-WebRequest)\b[^\n]*(?:127\.0\.0\.1|localhost|\[::1\])/i;

export function isTestOrHelperFile(relPath: string): boolean {
  const norm = String(relPath || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm) return true;
  return TEST_OR_HELPER_RE.test(norm);
}

/** Classify ONE file's UI surface from its relative path and UTF-8 content. */
export function detectAppSurfaceFromFile(relPath: string, content: string): AppUiSurface {
  const norm = String(relPath || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm || isTestOrHelperFile(norm)) return "none";
  const ext = path.extname(norm).toLowerCase();
  const body = String(content || "");

  if (ext === ".py" || ext === ".pyw") {
    if (DESKTOP_GUI_PY_RE.test(body)) return "desktop-gui";
    if (WEB_TEMPLATE_APP_RE.test(body)) return "web-ui";
    return "none";
  }
  if (ext === ".html" || ext === ".htm") {
    if (WEB_HTML_CONTENT_RE.test(body)) return "web-ui";
    return "none";
  }
  if (ext === ".jsx" || ext === ".tsx" || ext === ".vue" || ext === ".svelte") {
    return "web-ui";
  }
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".ts") {
    if (DESKTOP_GUI_JS_RE.test(body)) return "desktop-gui";
    if (WEB_TEMPLATE_APP_RE.test(body)) return "web-ui";
    return "none";
  }
  return "none";
}

/** Inspect ONLY the files created/edited in THIS turn (`writtenPaths`) to
 *  determine whether the agent built/modified a runnable Desktop GUI or Web UI. */
export function detectAppSurface(writtenPaths: Iterable<string>, cwd: string): DetectedUiApp {
  const root = path.resolve(cwd);
  let webEntry = "";
  for (const raw of writtenPaths) {
    if (!raw) continue;
    const abs = path.isAbsolute(raw) ? raw : path.resolve(root, raw);
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..") || isTestOrHelperFile(rel)) continue;
    let content = "";
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > 512 * 1024) continue;
      content = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const surface = detectAppSurfaceFromFile(rel, content);
    if (surface === "desktop-gui") {
      return { surface: "desktop-gui", entryFile: rel };
    }
    if (surface === "web-ui" && !webEntry) {
      webEntry = rel;
    }
  }
  if (webEntry) return { surface: "web-ui", entryFile: webEntry };
  return { surface: "none", entryFile: "" };
}

/** Check whether a passing test/command in plugin-disabled fallback mode
 *  genuinely exercised GUI window instantiation (not helper-only unit tests). */
function isDesktopFallbackVerification(
  call: ParsedToolCall,
  output: string,
  entryFile: string,
  cwd?: string,
): boolean {
  if (!verificationOutputOk(output)) return false;
  const entryBase = path.basename(entryFile, path.extname(entryFile)).toLowerCase();
  const cmd =
    call.name === "bash" && typeof call.args.command === "string"
      ? call.args.command
      : call.name === "pyrun" && typeof call.args.code === "string"
        ? call.args.code
        : "";
  // Direct instantiation / startup smoke check via bash/pyrun
  if (cmd) {
    const mentionsEntry = !entryBase || cmd.toLowerCase().includes(entryBase);
    const constructsUi =
      /\.(?:update|update_idletasks|destroy)\s*\(/.test(cmd) ||
      /\b(?:CTk|Tk|QApplication|mainloop)\b/.test(cmd) ||
      (entryFile && new RegExp(`\\bpython(?:3)?\\s+["']?[^"'\\n]*${entryBase}\\.py`, "i").test(cmd));
    if (mentionsEntry && constructsUi && exitOk(output)) return true;
  }
  // Or pytest/run_tests where the executed test file actually constructs the UI class
  if ((call.name === "run_tests" || (call.name === "bash" && /\b(?:pytest|unittest)\b/i.test(cmd))) && cwd) {
    const testPathArg =
      call.name === "run_tests" && typeof call.args.path === "string"
        ? call.args.path
        : (() => {
            const m = /["']?([^\s"'&|;]*test[^\s"'&|;]*\.py)["']?/i.exec(cmd);
            return m ? m[1] : "";
          })();
    if (testPathArg) {
      try {
        const abs = path.isAbsolute(testPathArg) ? testPathArg : path.resolve(cwd, testPathArg);
        const testSrc = fs.readFileSync(abs, "utf8");
        const instantiatesWindow =
          /\.(?:update|update_idletasks)\s*\(/.test(testSrc) &&
          /\.(?:destroy|quit)\s*\(/.test(testSrc);
        if (instantiatesWindow) return true;
      } catch { /* ignore unreadable test path */ }
    }
  }
  return false;
}

export class UiVerificationGate {
  private progress: UiE2EProgress = {
    launched: false,
    inspected: false,
    interacted: false,
    logClean: false,
    closed: false,
    fallbackVerified: false,
  };

  resetTurn(): void {
    this.progress = {
      launched: false,
      inspected: false,
      interacted: false,
      logClean: false,
      closed: false,
      fallbackVerified: false,
    };
  }

  /** Strict invalidation law: any subsequent edit/write to app code resets
   *  Tier-2 UI verification so a late edit can never ship untested. */
  noteCodeMutation(): void {
    this.resetTurn();
  }

  snapshot(): UiE2EProgress {
    return { ...this.progress };
  }

  observeRound(roundCalls: ParsedToolCall[], roundOutputs: string[], opts: UiObserveOpts): void {
    if (opts.surface === "none") return;

    for (let i = 0; i < roundCalls.length; i++) {
      const c = roundCalls[i];
      const out = roundOutputs[i] ?? "";

      if (opts.surface === "desktop-gui") {
        if (c.name === "computer_window") {
          const act = String(c.args?.action ?? "").toLowerCase();
          const crashed = GUI_CRASH_RE.test(out.trim()) || GUI_TRACEBACK_RE.test(out);
          if (act === "launch") {
            if (crashed) {
              this.progress.launched = false;
              this.progress.logClean = false;
            } else {
              this.progress.launched = true;
              this.progress.closed = false;
            }
          } else if (act === "log") {
            if (crashed) {
              this.progress.logClean = false;
            } else if (this.progress.launched) {
              this.progress.logClean = true;
            }
          } else if (act === "close") {
            if (!crashed && this.progress.launched) {
              this.progress.closed = true;
            }
          }
        } else if ((c.name === "computer_tree" || c.name === "computer_screenshot") && this.progress.launched) {
          if (!GUI_CRASH_RE.test(out.trim())) {
            this.progress.inspected = true;
          }
        } else if ((c.name === "computer_click" || c.name === "computer_type" || c.name === "computer_key") && this.progress.launched) {
          if (!GUI_CRASH_RE.test(out.trim())) {
            this.progress.interacted = true;
          }
        } else if (!opts.hasComputerPlugin) {
          if (isDesktopFallbackVerification(c, out, opts.entryFile, opts.cwd)) {
            this.progress.fallbackVerified = true;
          }
        }
      } else if (opts.surface === "web-ui") {
        if (c.name === "browser_navigate") {
          const url = typeof c.args?.url === "string" ? c.args.url : "";
          const failed = /^(?:ERROR:|FAIL)/i.test(out.trim());
          if (!failed && LOCAL_BROWSER_URL_RE.test(url)) {
            this.progress.launched = true;
          }
        } else if ((c.name === "browser_snapshot" || c.name === "browser_screenshot") && this.progress.launched) {
          const domBad = /\[DOM HEALTH\]\s*ISSUES DETECTED/i.test(out) || /^(?:ERROR:|FAIL)/i.test(out.trim());
          if (domBad) {
            this.progress.inspected = false;
            this.progress.logClean = false;
          } else {
            this.progress.inspected = true;
            this.progress.logClean = true;
          }
        } else if ((c.name === "browser_click" || c.name === "browser_type" || c.name === "browser_assert") && this.progress.launched) {
          const failed =
            /^(?:ERROR:|ASSERT FAIL:|WARNING:)/i.test(out.trim()) ||
            /\[DOM HEALTH\]\s*ISSUES DETECTED/i.test(out);
          if (failed) {
            this.progress.interacted = false;
            this.progress.logClean = false;
          } else {
            this.progress.interacted = true;
          }
        } else if (!opts.hasBrowserPlugin && c.name === "bash" && typeof c.args?.command === "string") {
          const cmd = c.args.command;
          if ((LOCAL_CURL_HTTP_RE.test(cmd) || PYTHON_LOCAL_HTTP_RE.test(cmd)) && verificationOutputOk(out)) {
            const has200 = /\b200\b/.test(out) || /Status:\s*200\b/i.test(out);
            const hasErr = /\b(?:Status:\s*[45]\d\d|HTTP\/[\d.]+\s+[45]\d\d)\b/i.test(out);
            if (has200 && !hasErr) {
              this.progress.fallbackVerified = true;
            }
          }
        }
      }
    }
  }

  isSatisfied(surface: AppUiSurface, hasComputerPlugin: boolean, hasBrowserPlugin: boolean): boolean {
    if (surface === "none") return true;
    if (surface === "desktop-gui") {
      if (hasComputerPlugin) {
        return this.progress.launched && this.progress.inspected && this.progress.interacted && this.progress.logClean;
      }
      return this.progress.fallbackVerified;
    }
    if (surface === "web-ui") {
      if (hasBrowserPlugin) {
        return this.progress.launched && this.progress.inspected && this.progress.interacted && this.progress.logClean;
      }
      return this.progress.fallbackVerified;
    }
    return true;
  }

  buildMissingStepsNotice(
    surface: AppUiSurface,
    entryFile: string,
    hasComputerPlugin: boolean,
    hasBrowserPlugin: boolean,
  ): string {
    const p = this.progress;
    const mark = (ok: boolean) => (ok ? "✓" : "✗");

    if (surface === "desktop-gui") {
      if (hasComputerPlugin) {
        const launchCmd = entryFile.endsWith(".py") || entryFile.endsWith(".pyw")
          ? `python ${entryFile}`
          : entryFile;
        return (
          `[system harness notice: automated guard, NOT user text] [live UI verification required] ` +
          `You built/modified a Desktop GUI app (${entryFile}), and helper/unit tests alone do NOT prove the real GUI launches or runs without widget/runtime errors. ` +
          `Before delivering your final summary, complete the automated live GUI E2E checklist:\n` +
          `${mark(p.launched)} 1. Launch the real app: computer_window {action:"launch", command:"${launchCmd}"}\n` +
          `${mark(p.inspected)} 2. Inspect the live window: computer_tree {pid} (or computer_screenshot)\n` +
          `${mark(p.interacted)} 3. Exercise real UI controls/tabs: computer_click {ref} / computer_type\n` +
          `${mark(p.logClean)} 4. Check startup/runtime log for ZERO tracebacks: computer_window {action:"log", pid}\n` +
          `${mark(p.closed)} 5. Close cleanly when green: computer_window {action:"close", pid}\n` +
          `If launching or clicking produces any Traceback/ValueError/TclError, fix ${entryFile} immediately and re-run the checklist until clean.`
        );
      }
      return (
        `[system harness notice: automated guard, NOT user text] [live UI verification required] ` +
        `You built/modified a Desktop GUI app (${entryFile}), and helper-only unit tests do NOT prove the main window class instantiates without widget/API errors. ` +
        `The native computer plugin is disabled, so run a REAL instantiation & startup smoke test NOW via bash/pytest that actually constructs the main window class from ${entryFile}, calls update() / invokes key callbacks, asserts real state, and calls destroy() cleanly with exit code 0.`
      );
    }

    if (surface === "web-ui") {
      if (hasBrowserPlugin) {
        return (
          `[system harness notice: automated guard, NOT user text] [live UI verification required] ` +
          `You built/modified a Web UI app (${entryFile}), and static checks alone do NOT prove the page renders cleanly with zero JS console/runtime errors. ` +
          `Complete the automated live browser E2E checklist NOW:\n` +
          `${mark(p.launched)} 1. Open the local app: browser_navigate (http://127.0.0.1:... or file:///...)\n` +
          `${mark(p.inspected && p.logClean)} 2. Verify rendered DOM & zero JS/console/network errors: browser_snapshot ([DOM HEALTH] OK)\n` +
          `${mark(p.interacted)} 3. Test real user interaction/assertions: browser_click / browser_type / browser_assert\n` +
          `If [DOM HEALTH] reports any JS/console/network error, fix ${entryFile} and re-verify before finishing.`
        );
      }
      return (
        `[system harness notice: automated guard, NOT user text] [live UI verification required] ` +
        `You built/modified a Web UI app (${entryFile}). The native browser plugin is disabled, so verify the live app by serving it briefly on a free localhost port (NOT 8080), confirming HTTP 200 with curl/Python urllib (plus node --check on JS files), and stopping that exact server PID before finishing.`
      );
    }

    return "";
  }
}
