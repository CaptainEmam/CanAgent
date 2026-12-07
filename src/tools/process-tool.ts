/* ── Managed Background Process Tool (`process`) ────────────────────────────
 * Clean lifecycle for local dev servers and background daemons during a turn:
 *   - `start`: spawns a background process (gated by bashguard), optionally
 *     waits for a TCP port on 127.0.0.1 to become ready, and captures rolling
 *     stdout/stderr logs so startup crashes surface immediately.
 *   - `logs`: inspects process status + captured output tail.
 *   - `list`: lists all managed processes.
 *   - `stop`: terminates the exact process tree (`taskkill /T /F /PID` on
 *     Windows; signal on POSIX) for one id or `"all"`.
 * Automatically drained on turn teardown via `stopAllManagedProcesses()`.
 * Author: CanAgent */
import { spawn, exec, type ChildProcess } from "node:child_process";
import net from "node:net";
import { ToolError, type Tool } from "../types";
import { classifyBashCommand } from "./bashguard";

const MAX_MANAGED_PROCS = 5;
const MAX_LOG_CHARS = 32_000;
const DEFAULT_READY_TIMEOUT_MS = 5_000;
const MAX_READY_TIMEOUT_MS = 20_000;

export interface ManagedProcessInfo {
  id: string;
  pid: number;
  command: string;
  port?: number;
  startedAt: number;
  exited: boolean;
  exitCode: number | null;
  exitSignal: string | null;
}

interface ManagedProcessEntry extends ManagedProcessInfo {
  child: ChildProcess;
  logs: string;
}

const managed = new Map<string, ManagedProcessEntry>();
let seq = 0;

function appendLog(entry: ManagedProcessEntry, chunk: Buffer | string): void {
  const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
  if (!text) return;
  entry.logs += text;
  if (entry.logs.length > MAX_LOG_CHARS) {
    entry.logs = "…(earlier logs trimmed)…\n" + entry.logs.slice(-(MAX_LOG_CHARS - 64));
  }
}

function isTcpPortOpen(port: number, host = "127.0.0.1", timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function killProcessTree(pid: number, child: ChildProcess): Promise<void> {
  if (!pid || pid <= 0) return Promise.resolve();
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      exec(`taskkill /T /F /PID ${pid}`, { windowsHide: true, timeout: 10_000 }, () => {
        try { child.kill(); } catch { /* already gone */ }
        resolve();
      });
    });
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
  }
  return sleep(150).then(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-pid, "SIGKILL"); } catch {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
      }
    }
  });
}

export function listManagedProcesses(): ManagedProcessInfo[] {
  return [...managed.values()].map(({ child: _c, logs: _l, ...info }) => info);
}

/** Stop every still-running managed background process (called automatically on
 *  Agent.run() teardown and process exit). Returns "" if nothing was running. */
export async function stopAllManagedProcesses(): Promise<string> {
  const running = [...managed.values()].filter((e) => !e.exited);
  if (running.length === 0) {
    managed.clear();
    return "";
  }
  const stopped: string[] = [];
  for (const e of running) {
    await killProcessTree(e.pid, e.child);
    e.exited = true;
    stopped.push(e.port ? `${e.id} (port ${e.port}, PID ${e.pid})` : `${e.id} (PID ${e.pid})`);
  }
  managed.clear();
  return `🧹 teardown: stopped managed background process(es): ${stopped.join(", ")}`;
}

// Best-effort cleanup if the Node host exits abruptly
process.once("exit", () => {
  for (const e of managed.values()) {
    if (!e.exited) {
      try { e.child.kill(); } catch { /* ignore */ }
    }
  }
});

export const processTool: Tool = {
  spec: {
    name: "process",
    description:
      "Manage background dev servers and daemons cleanly with readiness probing, live logs, and automatic teardown. " +
      "Prefer this over `start /b` + `netstat` + `taskkill` for starting local HTTP/API servers. " +
      "Actions: start (command, optional port & id), logs (id), list, stop (id or 'all').",
    parameters: {
      action: "One of: start | logs | list | stop",
      command: "Shell command to launch in background (optional; required for action='start')",
      port: "Optional integer TCP port on 127.0.0.1 to wait for readiness when action='start'",
      id: "Optional process label (for start/logs/stop; pass 'all' or omit on stop to stop every managed process)",
      ready_timeout_ms: "Optional integer readiness wait timeout in ms (default 5000, max 20000)",
    },
    needsPermission: "bash",
  },
  async run(args, ctx) {
    const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
    if (!action) {
      throw new ToolError('process requires "action": one of start | logs | list | stop');
    }

    if (action === "list") {
      const items = listManagedProcesses();
      if (items.length === 0) return { output: "No managed background processes." };
      const lines = items.map((p) => {
        const status = p.exited ? `exited(${p.exitCode ?? p.exitSignal ?? "?"})` : "running";
        const portPart = p.port ? ` port=${p.port}` : "";
        return `  - ${p.id} [pid=${p.pid}${portPart} ${status}]: ${p.command}`;
      });
      return { output: `Managed processes (${items.length}):\n${lines.join("\n")}` };
    }

    if (action === "logs") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) throw new ToolError('process action "logs" requires "id" (run action="list" to see ids).');
      const entry = managed.get(id);
      if (!entry) throw new ToolError(`Unknown managed process id "${id}".`);
      const status = entry.exited
        ? `exited (code=${entry.exitCode ?? "?"}, signal=${entry.exitSignal ?? "none"})`
        : "running";
      const tail = entry.logs.trim() ? entry.logs.slice(-4000) : "(no output yet)";
      return {
        output: `process "${entry.id}" [pid=${entry.pid}${entry.port ? ` port=${entry.port}` : ""} status=${status}]:\n${tail}`,
      };
    }

    if (action === "stop") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id || id.toLowerCase() === "all") {
        const msg = await stopAllManagedProcesses();
        return { output: msg || "No running managed processes to stop." };
      }
      const entry = managed.get(id);
      if (!entry) throw new ToolError(`Unknown managed process id "${id}".`);
      if (!entry.exited) {
        await killProcessTree(entry.pid, entry.child);
        entry.exited = true;
      }
      managed.delete(id);
      return { output: `stopped process "${id}" (PID ${entry.pid}${entry.port ? `, port ${entry.port}` : ""}).` };
    }

    if (action === "start") {
      const command = typeof args.command === "string" ? args.command.trim() : "";
      if (!command) throw new ToolError('process action "start" requires a non-empty "command".');

      // Enforce bashguard safety policy (including protectedPorts shield)
      const verdict = classifyBashCommand(command, ctx.cwd, { protectedPorts: ctx.protectedPorts });
      if (verdict.verdict === "deny") {
        throw new ToolError(`BLOCKED by safety policy: ${verdict.reason}`);
      }

      const rawPort = args.port !== undefined && args.port !== null && String(args.port).trim() !== ""
        ? Number(args.port)
        : undefined;
      if (rawPort !== undefined && (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535)) {
        throw new ToolError(`Invalid port: ${String(args.port)} (expected integer 1..65535).`);
      }
      if (rawPort !== undefined && ctx.protectedPorts?.includes(rawPort)) {
        throw new ToolError(
          `BLOCKED: port ${rawPort} is protected (used by the model server). Pick another free port (e.g. 8123).`,
        );
      }

      // Evict already-exited entries before checking concurrency cap
      const activeCount = [...managed.values()].filter((e) => !e.exited).length;
      if (activeCount >= MAX_MANAGED_PROCS) {
        throw new ToolError(
          `Too many running managed processes (${activeCount}/${MAX_MANAGED_PROCS}). Stop an existing one with process({action:"stop", id:...}) first.`,
        );
      }

      const customId = typeof args.id === "string" ? args.id.trim() : "";
      const id = customId || `proc-${++seq}`;
      const existing = managed.get(id);
      if (existing && !existing.exited) {
        await killProcessTree(existing.pid, existing.child);
        existing.exited = true;
      }

      const isWin = process.platform === "win32";
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PYTHONUTF8: process.env.PYTHONUTF8 || "1",
        PYTHONIOENCODING: process.env.PYTHONIOENCODING || "utf-8",
      };
      const child = isWin
        ? spawn(command, {
            cwd: ctx.cwd,
            env,
            shell: true,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          })
        : spawn("/bin/sh", ["-c", command], {
            cwd: ctx.cwd,
            env,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
          });

      const entry: ManagedProcessEntry = {
        id,
        pid: child.pid ?? 0,
        command,
        port: rawPort,
        startedAt: Date.now(),
        exited: false,
        exitCode: null,
        exitSignal: null,
        child,
        logs: "",
      };
      managed.set(id, entry);

      child.stdout?.on("data", (d) => appendLog(entry, d));
      child.stderr?.on("data", (d) => appendLog(entry, d));
      child.once("exit", (code, sig) => {
        entry.exited = true;
        entry.exitCode = code;
        entry.exitSignal = sig;
      });
      child.once("error", (err) => {
        appendLog(entry, `spawn error: ${err.message}\n`);
        entry.exited = true;
      });

      const rawTimeout = args.ready_timeout_ms !== undefined ? Number(args.ready_timeout_ms) : DEFAULT_READY_TIMEOUT_MS;
      const readyTimeoutMs = Number.isFinite(rawTimeout)
        ? Math.max(300, Math.min(MAX_READY_TIMEOUT_MS, rawTimeout))
        : DEFAULT_READY_TIMEOUT_MS;

      if (rawPort !== undefined) {
        const deadline = Date.now() + readyTimeoutMs;
        while (Date.now() < deadline) {
          if (entry.exited) break;
          if (await isTcpPortOpen(rawPort)) {
            const tail = entry.logs.trim() ? `\nStartup output:\n${entry.logs.slice(-1000)}` : "";
            return {
              output: `started process id="${id}" pid=${entry.pid} — port ${rawPort} is READY (http://127.0.0.1:${rawPort}/)${tail}`,
            };
          }
          await sleep(150);
        }
        if (entry.exited) {
          const tail = entry.logs.trim() || "(no output)";
          managed.delete(id);
          return {
            output: `ERROR: process "${id}" exited early (code=${entry.exitCode ?? "?"}) before port ${rawPort} became ready.\nOutput:\n${tail.slice(-2000)}`,
          };
        }
        const tail = entry.logs.trim() ? `\nRecent output:\n${entry.logs.slice(-1000)}` : "";
        return {
          output: `WARNING: started process id="${id}" pid=${entry.pid}, but port ${rawPort} did not accept connections within ${readyTimeoutMs}ms (process is still running — inspect with process({action:"logs", id:"${id}"}) or stop it).${tail}`,
        };
      }

      // No port specified: brief grace period to catch instant crash
      await sleep(350);
      if (entry.exited) {
        const tail = entry.logs.trim() || "(no output)";
        managed.delete(id);
        return {
          output: `ERROR: process "${id}" exited immediately (code=${entry.exitCode ?? "?"}).\nOutput:\n${tail.slice(-2000)}`,
        };
      }
      const tail = entry.logs.trim() ? `\nInitial output:\n${entry.logs.slice(-800)}` : "";
      return { output: `started process id="${id}" pid=${entry.pid} (running).${tail}` };
    }

    throw new ToolError(`Unknown process action "${action}". Use one of: start | logs | list | stop.`);
  },
};
