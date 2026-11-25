import { exec } from "node:child_process";

/* ── Process Lifecycle & Teardown Harness ──────────────────────────────────
 *  Prevents orphan zombie servers and the next run's "address already in
 *  use" (WinError 10048). The agent records the ports its bash commands
 *  SPAWNED this run (start "" /B recipe, uvicorn, http.server, flask…);
 *  when the task ends, anything still LISTENING on those ports is stopped
 *  by its EXACT PID (netstat → taskkill /F /PID — never by image name).
 *  Ports that were merely curled/referenced are never touched.
 *
 *  OWNERSHIP CHECK (live RCA 2026-11-12): a registered port can end up
 *  shared — python's http.server sets SO_REUSEADDR and on Windows it
 *  DUAL-BINDS an occupied port, so the netstat sweep sees TWO listeners
 *  (the agent's python AND the user's model server on the same port). The
 *  old code taskkilled BOTH — murdering the user's llama-server. Now every
 *  candidate PID's command line is probed first: only a listener whose
 *  command line matches the spawn signature that registered the port is
 *  stopped; a foreign listener is spared and reported. The model endpoint's
 *  own port is additionally never registered at all (agent.ts). */

/** Bash commands that LAUNCH a background process. Only their ports enter
 *  the teardown registry — other commands (curl, pytest, pip) don't count. */
const SPAWN_RE =
  /start\s+"[^"\r\n]*"\s+\/?B\b|start\s+\/?B\b|uvicorn\b|http\.server\b|flask\s+run\b|hypercorn\b|daphne\b/i;

/** Ports harvested from a spawn-signature command (--port N, localhost:N,
 *  127.0.0.1:N, 0.0.0.0:N, "port N") and optionally its stdout/stderr (e.g.
 *  `start /b python run_server.py` printing "Uvicorn running on http://0.0.0.0:8001").
 *  Empty for non-spawning commands (curl, pytest, pip). */
export function extractSpawnPorts(command: string, output?: string): number[] {
  if (!command || !SPAWN_RE.test(command)) return [];
  const out = new Set<number>();
  const scan = (text: string) => {
    for (const m of text.matchAll(
      /(?:--port[=\s]+|localhost:|127\.0\.0\.1:|0\.0\.0\.0:|\bport\s+|\bhttp\.server\s+|\bhypercorn\s+|\bdaphne\s+)(\d{1,5})/gi,
    )) {
      const p = Number(m[1]);
      if (p >= 1 && p <= 65535) out.add(p);
    }
  };
  scan(command);
  if (output) scan(output);
  return [...out];
}

/** Port → the bash command that registered it (the ownership evidence at
 *  kill time). A plain number[] is accepted for compatibility and treated
 *  as "no registering command recorded". */
export type SpawnRegistry = Map<number, string>;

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

/** Distinctive tokens of the registering spawn command (programs/scripts —
 *  not flags, not IPs/ports, not URLs, not shell plumbing) used to recognize
 *  OUR listener among same-port strangers. */
const SPAWN_NOISE_TOKENS = new Set([
  "start", "cmd", "ping", "curl", "wget", "type", "findstr", "netstat",
  "taskkill", "nul", "echo", "set", "timeout", "exit", "rem", "bin", "exe",
]);

export function spawnSignatureTokens(registeredCommand: string): string[] {
  const out = new Set<string>();
  for (const raw of String(registeredCommand ?? "").split(/[\s'"&|;()<>]+/)) {
    if (!raw) continue;
    if (/^[-/]/.test(raw)) continue; // flags: /B, -n, --port
    if (/^[a-z]:[\\/]/i.test(raw)) continue; // drive paths
    if (/^https?:/i.test(raw)) continue; // URLs
    const t = raw.toLowerCase().replace(/^[\\/]+|[\\/]+$/g, "");
    if (t.length < 3) continue;
    if (/^[\d.:]+$/.test(t)) continue; // ports, IPs, versions
    if (SPAWN_NOISE_TOKENS.has(t)) continue;
    out.add(t);
  }
  return [...out];
}

/** Does this listener's command line plausibly belong to OUR spawn? True
 *  when it carries a spawn signature (http.server/uvicorn/flask…) or one of
 *  the registering command's distinctive tokens (server.js, main.py…). */
export function commandLineMatchesSpawn(cmdLine: string, registeredCommand: string): boolean {
  const line = String(cmdLine ?? "");
  if (!line.trim()) return true; // no evidence → caller falls back to old behavior
  if (SPAWN_RE.test(line)) return true;
  const tokens = spawnSignatureTokens(registeredCommand);
  if (tokens.length === 0) return true; // nothing to match against → old behavior
  const lower = line.toLowerCase();
  return tokens.some((t) => lower.includes(t));
}

/** Read a PID's command line (PowerShell Get-CimInstance; wmic is gone on
 *  current Windows). Empty string when unreadable (gone, denied, no PS). */
async function commandLineOfPid(runner: ShellRunner, pid: number): Promise<string> {
  return (
    await runner(
      `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine"`,
    )
  ).trim();
}

/** Stop every process still LISTENING on the given ports by exact PID —
 *  but ONLY listeners whose command line matches the spawn that registered
 *  the port (ownership check; unreadable cmdlines keep the old stop
 *  behavior so cleanup never silently regresses). Returns "" when nothing
 *  was left running, else a UI summary line. */
export async function teardownSpawnedWith(
  runner: ShellRunner,
  spawned: SpawnRegistry | number[],
): Promise<string> {
  if (process.platform !== "win32") return "";
  const registry: SpawnRegistry =
    spawned instanceof Map
      ? spawned
      : new Map((spawned as number[]).map((p) => [p, ""]));
  if (registry.size === 0) return "";
  const netstat = await runner("netstat -ano -p tcp");
  const stopped: string[] = [];
  const spared: string[] = [];
  for (const [port, registeredCommand] of registry) {
    for (const pid of pidsListeningOnPort(netstat, port)) {
      // exact-PID stop — the only honest way (image-name taskkill is banned)
      const cmdLine = await commandLineOfPid(runner, pid);
      if (!commandLineMatchesSpawn(cmdLine, registeredCommand)) {
        // foreign listener sharing the port (RCA 2026-11-12: the user's
        // llama-server) — NEVER touch it, just say so
        spared.push(`port ${port} → PID ${pid} (not agent-spawned — left running)`);
        continue;
      }
      await runner(`taskkill /F /PID ${pid}`);
      stopped.push(`port ${port} → PID ${pid}`);
    }
  }
  const parts: string[] = [];
  if (stopped.length)
    parts.push(
      "🧹 teardown: stopped leftover processes still running after the task ended: " +
        stopped.join(", "),
    );
  if (spared.length) parts.push("🛡️ kept foreign listeners alive: " + spared.join(", "));
  return parts.join(" · ");
}

/** Production entry point (real netstat/taskkill). */
export function teardownSpawned(spawned: SpawnRegistry | number[]): Promise<string> {
  return teardownSpawnedWith(execRunner, spawned);
}
