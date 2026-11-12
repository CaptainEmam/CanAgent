/* ── PLUGIN SYSTEM — MCP stdio client ──────────────────────────────────
 * Plugins declare their executable surface as MCP servers (ZCode manifest
 * `mcpServers`, inline or `.mcp.json`). The REAL tool schemas live inside
 * the bundled server (dist/server.mjs), not in the manifest — so the only
 * honest way to extract JSON Schema tool specs is the standard handshake:
 * spawn the server over stdio, initialize, tools/list, then tools/call per
 * dispatch. Zero dependencies: newline-delimited JSON-RPC on the child's
 * stdio (verified live against plugins/documents/0.2.1/dist/server.mjs:
 * 15 tools returned, real tools/call round-trip).
 *
 * Lifecycle: the client is LAZY (spawned on first use), kept ALIVE across
 * turns (viewer state — open_document then read_document — lives in the
 * server process), and killed at process exit (sync "exit" hook installed
 * by PluginHost). A dead server is re-spawned transparently on next use. */

import { spawn, type ChildProcess } from "node:child_process";
import { ToolError } from "../types";
import { BLOCKED_ENV } from "./loader";

/* ── F10 (production hardening 2026-11-12): NO WHOLESALE ENV INHERITANCE ──
 * The old spawn passed `{ ...process.env, ...manifestEnv }` — every secret
 * in the host environment (AGENT_API_KEY, CANAGENT_SERVER_TOKEN, cloud
 * credentials of every dev tool on the machine) flowed into every third-
 * party plugin server. A child now receives ONLY a minimal OS-runtime
 * allowlist plus the manifest's own entries (already template-expanded and
 * BLOCKED_ENV-filtered at resolve time; re-filtered here as belt). */
const CHILD_ENV_ALLOW = /^(?:PATH|PATHEXT|COMSPEC|SYSTEMROOT|SYSTEMDRIVE|WINDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|USERNAME|COMPUTERNAME|OS|PROCESSOR_ARCHITECTURE|PROCESSOR_LEVEL|PROCESSOR_REVISION|LANG|TERM|HOMEDRIVE|HOMEPATH|USERPROFILE|NUMBER_OF_PROCESSORS|SESSIONNAME)$/i;

export function childEnv(manifestEnv: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (CHILD_ENV_ALLOW.test(k)) out[k] = v;
  }
  for (const [k, v] of Object.entries(manifestEnv ?? {})) {
    if (BLOCKED_ENV.test(k)) continue; // belt: resolve time already stripped these
    out[k] = v;
  }
  return out;
}

export interface McpToolDef {
  name: string;
  description?: string;
  /** Full JSON Schema for the tool's arguments (MCP inputSchema). */
  inputSchema?: Record<string, unknown>;
}

interface Pending {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface McpClientOptions {
  cwd?: string;
  env?: Record<string, string>;
  /** initialize + tools/list budget. Default 20s. */
  startupTimeoutMs?: number;
  /** tools/call budget. Default 120s (viewer captures can be slow). */
  callTimeoutMs?: number;
  /** Wire diagnostics sink (server stderr tail + protocol errors). */
  onDiag?: (line: string) => void;
}

const DEFAULT_STARTUP_MS = 20_000;
const DEFAULT_CALL_MS = 120_000;
const STDERR_TAIL_CAP = 4000;

export class McpStdioClient {
  private proc: ChildProcess | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private starting: Promise<void> | null = null;
  private dead = false;
  private stderrTail = "";
  private toolCache: McpToolDef[] | null = null;

  constructor(
    /** Human-facing server id (used in error lines), e.g. "documents". */
    private readonly serverId: string,
    private readonly command: string,
    private readonly args: string[],
    private readonly opts: McpClientOptions = {},
  ) {}

  get alive(): boolean {
    return !this.dead && this.proc !== null && this.proc.exitCode === null && !this.proc.killed;
  }

  /** Spawn + initialize + cache tools/list. Idempotent and RE-ENTRANT-safe:
   *  concurrent callers share the same startup promise; a failed startup is
   *  retried on the next call. */
  async start(): Promise<void> {
    if (this.alive && this.toolCache) return;
    if (this.starting) return this.starting;
    this.starting = this.doStart().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async doStart(): Promise<void> {
    this.killChild("respawn");
    const timeoutMs = this.opts.startupTimeoutMs ?? DEFAULT_STARTUP_MS;
    try {
      this.proc = spawn(this.command, this.args, {
        cwd: this.opts.cwd,
        env: childEnv(this.opts.env),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      this.dead = true;
      throw new ToolError(`[plugin:${this.serverId}] failed to spawn "${this.command}": ${String(err)}`);
    }
    this.dead = false;
    this.stderrTail = "";
    this.buf = "";
    const proc = this.proc;
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => this.onStdout(chunk));
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_CAP);
    });
    proc.on("exit", (code, sig) => {
      // Reject every in-flight request with the honest cause; the next
      // callTool() transparently respawns.
      this.dead = true;
      this.toolCache = null;
      const tail = this.stderrTail.trim().split("\n").slice(-4).join(" | ");
      this.rejectAll(new ToolError(
        `[plugin:${this.serverId}] MCP server exited (code=${code} signal=${sig ?? "-"})` +
        (tail ? ` stderr: ${tail}` : ""),
      ));
    });
    proc.on("error", (err) => {
      this.dead = true;
      this.rejectAll(new ToolError(`[plugin:${this.serverId}] spawn error: ${err.message}`));
    });

    try {
      await this.request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "canagent", version: "0.1.0" },
      }, timeoutMs);
      this.notify("notifications/initialized");
      const res = await this.request("tools/list", {}, timeoutMs);
      const tools = Array.isArray(res.tools) ? (res.tools as McpToolDef[]) : [];
      this.toolCache = tools.filter((t) => t && typeof t.name === "string");
    } catch (err) {
      this.killChild("startup failed");
      throw err instanceof ToolError ? err : new ToolError(`[plugin:${this.serverId}] startup failed: ${String(err)}`);
    }
  }

  /** Cached tool definitions from startup; empty when never started. */
  async listTools(): Promise<McpToolDef[]> {
    await this.start();
    return this.toolCache ?? [];
  }

  /** Execute a tool and return the joined text content. Throws ToolError on
   *  transport failure or MCP-level isError (honest failure, never a fake
   *  success). */
  async callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<string> {
    await this.start();
    const res = await this.request("tools/call", { name, arguments: args ?? {} },
      timeoutMs ?? this.opts.callTimeoutMs ?? DEFAULT_CALL_MS);
    const parts = Array.isArray(res.content) ? (res.content as Array<Record<string, unknown>>) : [];
    const texts = parts
      .filter((p) => typeof p.text === "string")
      .map((p) => String(p.text));
    let out = texts.join("\n").trim();
    if (!out && res.structuredContent !== undefined && res.structuredContent !== null) {
      try { out = JSON.stringify(res.structuredContent, null, 1); } catch { /* ignore */ }
    }
    if (res.isError === true) {
      throw new ToolError(out || `[plugin:${this.serverId}] tool "${name}" failed (MCP isError)`);
    }
    return out;
  }

  /** Kill the child and fail every pending request. */
  async shutdown(): Promise<void> {
    this.killChild("shutdown");
  }

  /* ── wire plumbing ── */

  private onStdout(chunk: string): void {
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line);
      } catch {
        this.opts.onDiag?.(`[plugin:${this.serverId}] non-JSON stdout: ${line.slice(0, 160)}`);
        continue;
      }
      const id = typeof msg.id === "number" ? msg.id : null;
      if (id === null) continue; // notification — ignored
      const p = this.pending.get(id);
      if (!p) continue;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (msg.error) {
        const e = msg.error as { message?: string };
        p.reject(new ToolError(`[plugin:${this.serverId}] ${String(e.message ?? JSON.stringify(msg.error))}`));
      } else {
        p.resolve((msg.result ?? {}) as Record<string, unknown>);
      }
    }
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const proc = this.proc;
    if (!proc || proc.exitCode !== null || this.dead) {
      return Promise.reject(new ToolError(`[plugin:${this.serverId}] MCP server is not running`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ToolError(`[plugin:${this.serverId}] ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new ToolError(`[plugin:${this.serverId}] write failed: ${String(err)}`));
      }
    });
  }

  private notify(method: string, params: Record<string, unknown> = {}): void {
    try {
      this.proc?.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch { /* a failed notification is never fatal */ }
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private killChild(reason: string): void {
    const proc = this.proc;
    this.proc = null;
    if (!proc || proc.exitCode !== null) return;
    this.rejectAll(new ToolError(`[plugin:${this.serverId}] MCP server stopped (${reason})`));
    try {
      proc.kill();
    } catch { /* already gone */ }
  }
}
