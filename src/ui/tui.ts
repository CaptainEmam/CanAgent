import readline from "node:readline";
import path from "node:path";
import { ansii as C } from "./ansi";
import type { Agent, AgentUi, ParsedToolCall } from "../agent/agent";
import { prettyPath } from "../runtime";
import { ensureHiddenDirSync } from "../util/hiddenDir";
import type { Config, Permissions } from "../config";

const {
  bold, dim, red, green, yellow, blue, magenta, cyan, gray, white, reset,
} = {
  bold: C.bold, dim: C.dim, red: C.red, green: C.green, yellow: C.yellow,
  blue: C.blue, magenta: C.magenta, cyan: C.cyan, gray: C.gray, white: C.white, reset: C.reset,
};

/** Minimal markdown-ish renderer for terminal output. */
function mdToTerminal(text: string): string {
  let out = text;
  // fenced code blocks → keep, but dim borders
  out = out.replace(/```(\w*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const lines = String(code).replace(/\n$/, "").split("\n").map((l: string) => `  ${cyan}${l}${reset}`);
    return [`  ${gray}┌─${lang ? ` ${lang} ` : ""}${"─".repeat(30)}${reset}`, ...lines, `  ${gray}${"─".repeat(34)}${reset}`].join("\n");
  });
  // inline code
  out = out.replace(/`([^`\n]+)`/g, `${yellow}$1${reset}`);
  // headers
  out = out.replace(/^#{1,6}\s+(.+)$/gm, `${bold}$1${reset}`);
  // bullets
  out = out.replace(/^(\s*)[-*]\s+/gm, `$1${magenta}•${reset} `);
  // bold
  out = out.replace(/\*\*([^*\n]+)\*\*/g, `${bold}$1${reset}`);
  return out;
}

const TOOL_ICONS: Record<string, string> = {
  read: "📄", write: "✍️ ", edit: "✏️ ", bash: "⚙️ ",
  glob: "🔎", grep: "🔍", list: "📂", walk: "🗺️ ",
  ast_read: "🧩", find_symbol: "🎯", find_references: "🔗",
  diagnostics: "🩺", worktree: "🌿", run_tests: "🧪",
};

export class Tui implements AgentUi {
  private rl: readline.Interface;
  private agent!: Agent;
  private cfg!: Config;
  private streaming = false;
  private pendingApproval: { resolve: (b: boolean) => void } | null = null;

  constructor() {
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: "",
      terminal: true,
    });
  }

  bind(agent: Agent, cfg: Config) {
    this.agent = agent;
    this.cfg = cfg;
  }

  setConfig(cfg: Config) {
    this.cfg = cfg;
  }

  private header() {
    console.log(`\n${bold}${blue}╔════════════════════════════════════════════╗${reset}`);
    console.log(`${bold}${blue}║${reset}   ${white}CanAgent${reset} ${dim}— local code agent${reset}       ${bold}${blue}║${reset}`);
    console.log(`${bold}${blue}╚════════════════════════════════════════════╝${reset}`);
    console.log(`${gray}  model: ${this.cfg.model}${reset}`);
    console.log(`${gray}  api:   ${this.cfg.baseURL}${reset}`);
    console.log(`${gray}  cwd:   ${process.cwd()}${reset}`);
    console.log(`${gray}  /help for commands · Ctrl+C twice to exit${reset}\n`);
  }

  private prompt() {
    if (this.pendingApproval) return;
    const arrow = `${bold}${green}>${reset} `;
    this.rl.setPrompt(arrow);
    this.rl.prompt(true);
  }

  private pauseReadline() {
    this.rl.pause();
  }
  private resumeReadline() {
    this.rl.resume();
    this.prompt();
  }

  async start(onInput: (text: string) => Promise<void>): Promise<void> {
    this.header();
    this.prompt();
    // DEEP AUDIT P2-23: the banner PROMISED "Ctrl+C twice to exit" but Node's
    // default SIGINT killed the process on the FIRST press — with no session
    // save. Implement the promise: first press = save + warn, second = exit.
    let lastSigint = 0;
    process.on("SIGINT", () => {
      const now = Date.now();
      if (now - lastSigint < 3000) {
        console.log(`\n${gray}bye 👋${reset}`);
        process.exit(0);
      }
      lastSigint = now;
      try {
        const f = saveSession(this.agent.visibleMessages());
        console.log(`\n${gray}⚠ Ctrl+C again to exit — session auto-saved → ${f}${reset}`);
      } catch {
        console.log(`\n${gray}⚠ Ctrl+C again to exit${reset}`);
      }
      this.prompt();
    });
    return new Promise((resolve) => {
      this.rl.on("line", (line) => {
        const text = line.trim();
        if (this.pendingApproval) {
          const ok = /^(y|yes|نعم|ايوه|اكمل|ok)$/i.test(text);
          const resolve = this.pendingApproval.resolve;
          this.pendingApproval = null;
          console.log(ok ? `${dim}→ approved${reset}` : `${dim}→ denied${reset}`);
          resolve(ok);
          this.prompt();
          return;
        }
        if (text) void (async () => {
          try {
            await onInput(text);
            // AUTOSAVE (audit P2-23): the TUI had NO heartbeat autosave (only
            // the server had one) — a crash lost the whole session. One save
            // per completed turn, best-effort.
            try { saveSession(this.agent.visibleMessages()); } catch { /* best-effort */ }
          } catch (e) {
            // audit P2-23: an escaped throw here was an unhandled rejection
            // that killed the process (Node 15+ default).
            console.log(`${dim}→ error: ${e instanceof Error ? e.message : String(e)}${reset}`);
          }
          this.prompt();
        })();
      });
      this.rl.on("close", () => {
        console.log(`\n${gray}bye 👋${reset}`);
        resolve();
      });
    });
  }

  /* ─────────── AgentUi implementation ─────────── */

  assistantStreamStart() {
    this.pauseReadline();
    process.stdout.write("\n");
    let wrote = false;
    // Buffer that hides <mtool>…</mtool> blocks from live output (the agent
    // executes them silently), while streaming everything else token by token.
    let buf = "";
    const TAG_OPEN = "<mtool";
    const TAG_CLOSE = "</mtool>";
    const write = (s: string) => {
      if (s) {
        wrote = true;
        this.streaming = true;
        process.stdout.write(mdInline(s));
      }
    };
    const holdBackLen = (s: string): number => {
      const max = Math.min(TAG_OPEN.length, s.length);
      for (let k = max; k > 0; k--) {
        if (s.endsWith(TAG_OPEN.slice(0, k))) return k;
      }
      return 0;
    };
    return {
      onDelta: (d: string) => {
        buf += d;
        // suppress complete/incoming tool blocks
        let openIdx: number;
        while ((openIdx = buf.indexOf(TAG_OPEN)) !== -1) {
          write(buf.slice(0, openIdx));
          const closeIdx = buf.indexOf(TAG_CLOSE, openIdx);
          if (closeIdx === -1) {
            buf = buf.slice(openIdx); // wait for closing tag
            return;
          }
          buf = buf.slice(closeIdx + TAG_CLOSE.length);
        }
        const hold = holdBackLen(buf);
        write(buf.slice(0, buf.length - hold));
        buf = buf.slice(buf.length - hold);
      },
      end: () => {
        if (buf) write(buf);
        buf = "";
        if (wrote) process.stdout.write("\n");
        this.streaming = false;
        this.resumeReadline();
      },
    };
  }

  toolStarted(name: string, args: Record<string, unknown>) {
    this.pauseReadline();
    const icon = TOOL_ICONS[name] ?? "🔧";
    const target =
      (args.path as string) ?? (args.pattern as string) ?? trim(argSummary(args), 60);
    console.log(`${gray}┌─${reset} ${icon} ${bold}${magenta}${name}${reset} ${dim}${target ?? ""}${reset}`);
  }

  toolStatus(msg: string) {
    console.log(`${gray}│${reset} ${dim}${msg.slice(0, 200)}${reset}`);
  }

  toolDone(name: string, _args: Record<string, unknown>, truncated: boolean) {
    console.log(`${gray}└─${reset} ${green}✓ ${name}${reset} ${truncated ? `${dim}(truncated)${reset}` : ""}`);
  }

  toolError(name: string, message: string) {
    console.log(`${gray}└─${reset} ${red}✗ ${name}: ${message.split("\n")[0].slice(0, 200)}${reset}`);
  }

  warn(msg: string) {
    console.log(`${yellow}⚠ ${msg}${reset}`);
  }

  info(msg: string) {
    console.log(`${blue}ℹ ${msg}${reset}`);
  }

  renderMarkdown(text: string) {
    this.pauseReadline();
    process.stdout.write("\n");
    console.log(mdToTerminal(text));
    console.log();
    this.resumeReadline();
  }

  async approveTool(kind: "bash" | "write" | "edit" | "browser" | "computer" | "workflow" | "mcp" | "skill", call: ParsedToolCall): Promise<boolean> {
    this.pauseReadline();
    this.pendingApproval = {} as { resolve: (b: boolean) => void };
    const p = new Promise<boolean>((resolve) => {
      (this.pendingApproval as { resolve: (b: boolean) => void }).resolve = resolve;
    });
    const summary = kind === "bash"
      ? String(call.args.command ?? "")
      : typeof call.args.script === "string" && call.args.script.trim()
        ? `${String(call.args.name ?? "workflow")}:\n${call.args.script}`
        : `${String(call.args.path ?? "")}`;
    console.log(`\n${yellow}┌─ AUTHORIZATION REQUESTED ─────────────────────────${reset}`);
    console.log(`${yellow}│${reset} tool: ${bold}${kind}${reset}`);
    console.log(`${yellow}│${reset} ${summary.slice(0, call.name === "bash" ? 300 : 2000)}`);
    console.log(`${yellow}└─ approve? ${bold}(y = yes / anything = no)${reset}`);
    this.rl.resume();
    this.rl.prompt(true);
    return p;
  }

  running(cmd: string) {
    console.log(`${gray}$${reset} ${white}${cmd}${reset}`);
  }

  success(msg: string) {
    console.log(`${green}✓ ${msg}${reset}`);
  }

  /** Handle slash commands. Return true if handled. */
  async handleCommand(input: string): Promise<boolean> {
    if (!input.startsWith("/")) return false;
    const [cmd, ...args] = input.slice(1).split(/\s+/);
    switch (cmd) {
      case "help":
        console.log(`
${bold}Commands:${reset}
  ${cyan}/help${reset}              show this help
  ${cyan}/new${reset}               start a fresh session (history cleared)
  ${cyan}/model${reset} <name>     switch model (e.g. /model qwen2.5-coder:14b)
  ${cyan}/url${reset} <baseURL>   switch API endpoint (e.g. /url http://localhost:11434/v1)
  ${cyan}/models${reset}           list models available at the current endpoint
  ${cyan}/perm${reset} <tool> <mode>  set permission: /perm bash allow|ask|deny
  ${cyan}/save${reset}             save this session to disk
  ${cyan}/sessions${reset}         list saved sessions
  ${cyan}/load${reset} <file>     load a saved session
  ${cyan}/history${reset}         show the current conversation
  ${cyan}/exit${reset}              quit (${dim}or Ctrl+C twice${reset})
`);
        return true;
      case "new":
        this.agent.resetHistory();
        this.info("started a new session");
        return true;
      case "model":
        if (args[0]) {
          this.agent.setConfig({ ...this.cfg, model: args[0] });
          this.success(`model → ${args[0]}`);
        } else this.info(`model: ${this.cfg.model}`);
        return true;
      case "url":
        if (args[0]) {
          this.agent.setConfig({ ...this.cfg, baseURL: args[0] });
          this.success(`baseURL → ${args[0]}`);
        } else this.info(`baseURL: ${this.cfg.baseURL}`);
        return true;
      case "perm": {
        const tool = args[0] as keyof Permissions | undefined;
        const mode = args[1] as Permissions[keyof Permissions] | undefined;
        if (tool && mode && ["bash", "write", "edit"].includes(tool) && ["allow", "ask", "deny"].includes(mode)) {
          this.agent.setConfig({ ...this.cfg, permissions: { ...this.cfg.permissions, [tool]: mode } });
          this.success(`permissions.${tool} = ${mode}`);
        } else {
          this.warn(`usage: /perm <bash|write|edit> <allow|ask|deny>` + `\n  current: ${JSON.stringify(this.cfg.permissions)}`);
        }
        return true;
      }
      case "sessions": {
        const files = listSessions();
        if (!files.length) this.info("no saved sessions");
        else files.forEach((f, i) => console.log(`  ${i + 1}. ${prettyPath(f)}`));
        return true;
      }
      case "load": {
        const file = args[0];
        if (!file) { this.warn("usage: /load <file>"); return true; }
        const resolved = path.isAbsolute(file) ? file : path.join(process.cwd(), ".sessions", file);
        const msgs = loadSession(resolved);
        if (!msgs) { this.warn("session file not found or invalid"); return true; }
        this.agent.loadMessages(msgs);
        this.success(`loaded ${msgs.length} messages from ${prettyPath(resolved)}`);
        return true;
      }
      case "save": {
        const f = saveSession(this.agent.visibleMessages());
        this.success(`saved → ${prettyPath(f)}`);
        return true;
      }
      case "history": {
        const msgs = this.agent.visibleMessages();
        for (const m of msgs) {
          const who = m.role === "user"
            ? (m.content.startsWith("<mresult") ? `${gray}[tool-result]${reset}` : `${blue}you${reset}`)
            : `${magenta}agent${reset}`;
          const body = m.content.replace(/<\/?mresult[^>]*>/g, "").trim().slice(0, 400);
          console.log(`${who}: ${body}${body.length >= 400 ? " …" : ""}`);
        }
        if (!msgs.length) this.info("(empty)");
        return true;
      }
      case "exit":
      case "quit":
        this.rl.close();
        process.exit(0);
      default:
        this.warn(`unknown command /${cmd}. Try /help`);
        return true;
    }
  }
}

/* ─────────── helpers ─────────── */

function mdInline(s: string): string {
  let out = s;
  // Inline formatting during streaming (safe: colors re-emit per chunk)
  out = out.replace(/`([^`\n]+)`/g, `${yellow}$1${reset}`);
  out = out.replace(/\*\*([^*\n]+)\*\*/g, `${bold}$1${reset}`);
  return out;
}

function argSummary(args: Record<string, unknown>): string {
  try { return JSON.stringify(args).slice(0, 80); } catch { return ""; }
}
function trim(s: string, n: number): string {
  if (!s) return "";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

import fs from "node:fs";
import type { ChatMessage } from "../providers/openai";

function sessionsDir(): string {
  return path.join(process.cwd(), ".sessions");
}
function listSessions(): string[] {
  try {
    return fs.readdirSync(sessionsDir()).filter((f) => f.endsWith(".json")).sort().reverse().map((f) => path.join(sessionsDir(), f));
  } catch { return []; }
}
function saveSession(messages: Array<{ role: string; content: string }>): string {
  ensureHiddenDirSync(sessionsDir());
  const f = path.join(sessionsDir(), `session-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(f, JSON.stringify(messages, null, 2), "utf8");
  return f;
}
function loadSession(file: string): ChatMessage[] | null {
  try {
    const arr = JSON.parse(fs.readFileSync(file, "utf8")) as Array<{ role: string; content: string }>;
    if (!Array.isArray(arr)) return null;
    return arr
      .filter((m) => ["user", "assistant"].includes(m.role) && typeof m.content === "string")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
  } catch { return null; }
}
