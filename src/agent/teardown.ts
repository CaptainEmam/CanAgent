import { exec } from "node:child_process";

/* ── Process Lifecycle & Teardown Harness ──────────────────────────────────
 *  Prevents orphan zombie servers and the next run's "address already in
 *  use" (WinError 10048). The agent records the ports its bash commands
 *  SPAWNED this run (start "" /B recipe, uvicorn, http.server, flask…);
 *  when the task ends, anything still LISTENING on those ports is stopped
 *  by its EXACT PID (netstat → taskkill /F /PID — never by image name).
 *  Ports that were merely curled/referenced are never touched, so a server
 *  the user had running before the task survives. */

/** Bash commands that LAUNCH a background process. Only their ports enter
 *  the teardown registry — other commands (curl, pytest, pip) don't count. */
const SPAWN_RE =
  /start\s+"[^"\r\n]*"\s+\/?B\b|start\s+\/?B\b|uvicorn\b|http\.server\b|flask\s+run\b|hypercorn\b|daphne\b/i;

/** Ports harvested from a spawn-signature command (--port N, localhost:N,
 *  127.0.0.1:N, 0.0.0.0:N, "port N"). Empty for non-spawning commands. */
export function extractSpawnPorts(command: string): number[] {
  if (!command || !SPAWN_RE.test(command)) return [];
  const out = new Set<number>();
  for (const m of command.matchAll(
    /(?:--port[=\s]+|localhost:|127\.0\.0\.1:|0\.0\.0\.0:|\bport\s+|\bhttp\.server\s+|\bhypercorn\s+|\bdaphne\s+)(\d{1,5})/gi,
  )) {
    const p = Number(m[1]);
    if (p >= 1 && p <= 65535) out.add(p);
  }
  return [...out];
}

/** Parse `netstat -ano -p tcp` output: which PIDs are LISTENING on `port`? */
export function pidsListeningOnPort(netstatOutput: string, port: number): number[] {
  const pids = new Set<number>();
  for (const raw of netstatOutput.split("\n")) {
    const m = /^\s*TCP\s+\S*:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(raw.replace(/\r$/, ""));
    if (m && Number(m[1]) === port) pids.add(Number(m[2]));
  }
  return [...pids];
}

export type ShellRunner = (command: string) => Promise<string>;

const execRunner: ShellRunner = (command) =>
  new Promise((resolve) => {
    exec(command, { windowsHide: true, timeout: 20_000 }, (err, stdout) =>
      resolve(String(stdout ?? "")),
    );
  });

/** Stop every process still LISTENING on the given ports by exact PID.
 *  Returns "" when nothing was left running, else a UI summary line. */
export async function teardownSpawnedWith(
  runner: ShellRunner,
  ports: number[],
): Promise<string> {
  if (process.platform !== "win32" || ports.length === 0) return "";
  const netstat = await runner("netstat -ano -p tcp");
  const stopped: string[] = [];
  for (const port of ports) {
    for (const pid of pidsListeningOnPort(netstat, port)) {
      // exact-PID stop — the only honest way (image-name taskkill is banned)
      await runner(`taskkill /F /PID ${pid}`);
      stopped.push(`port ${port} → PID ${pid}`);
    }
  }
  return stopped.length
    ? "🧹 teardown: stopped leftover processes still running after the task ended: " +
        stopped.join(", ")
    : "";
}

/** Production entry point (real netstat/taskkill). */
export function teardownSpawned(ports: number[]): Promise<string> {
  return teardownSpawnedWith(execRunner, ports);
}
