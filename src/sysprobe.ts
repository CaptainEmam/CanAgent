/* ── A2 — System environment probe ───────────────────────────────────
 * The agent could probe the MODEL server (context, generation cap) but
 * learned its own OS only by failing at it (lint rejections, missing
 * python, wrong venv). This probes the REAL environment once per workspace
 * (parallel, every item non-fatal and timeout-guarded) and injects a
 * compact section into the system prompt: the first round stops guessing.
 * Pure formatting lives in formatSysEnv (tested in sysprobe.test.cjs). */
import { execFile } from "node:child_process";
import * as os from "node:os";
import { detectPython, formatPythonInfo, type PythonInfo } from "./pythonenv";

export interface SysEnv {
  /** "win32 10.0.26300 x64" style line */
  osLine: string;
  /** process.version, e.g. "v22.17.0" */
  nodeVersion: string;
  /** git version string ("2.45.1.windows.1") or null when absent */
  gitVersion: string | null;
  /** resolved python (A5) — null when none found */
  python: PythonInfo | null;
  /** "pip 24.0" style line or null */
  pipLine: string | null;
  /** "cmd.exe" on Windows, "/bin/sh" elsewhere */
  shellLine: string;
  /** Desktop/GUI session availability (zero-cost env check; stops "headless" hallucinations) */
  desktopLine?: string | null;
  /** workspace root that was probed */
  cwd: string;
}

function probeLine(cmd: string, args: string[], timeoutMs = 4000): Promise<string | null> {
  return new Promise((res) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout) => {
        const v = String(stdout || "").trim();
        res(!err && v ? v : null);
      });
    } catch {
      res(null);
    }
  });
}

export async function probeSystemEnvUncached(cwd: string): Promise<SysEnv> {
  const [python, gitRaw, pipRaw] = await Promise.all([
    detectPython(cwd),
    probeLine("git", ["--version"]),
    // resolved through the interpreter so a venv reports ITS pip (bare `pip`
    // can point at another installation)
    (async () => {
      const py = await detectPython(cwd);
      if (!py) return null;
      const raw = await probeLine(py.exe, [...py.args, "-m", "pip", "--version"], 6000);
      const m = /^pip (\S+)/.exec(raw || "");
      return m ? `pip ${m[1]}` : null;
    })(),
  ]);
  const gitM = /^git version (\S+)/.exec(gitRaw || "");
  let desktopLine: string | null = null;
  if (process.platform === "win32") {
    const sess = String(process.env.SESSIONNAME ?? "").trim();
    desktopLine = /^services$/i.test(sess)
      ? "headless (Windows Services session)"
      : "interactive Windows desktop (GUI apps can launch)";
  } else if (process.platform === "darwin") {
    desktopLine = "interactive macOS desktop";
  } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    desktopLine = "interactive desktop";
  }
  return {
    osLine: `${os.platform()} ${os.release()} ${os.arch()}`,
    nodeVersion: process.version,
    gitVersion: gitM ? gitM[1] : null,
    python,
    pipLine: pipRaw,
    shellLine: process.platform === "win32" ? "cmd.exe" : "/bin/sh",
    desktopLine,
    cwd,
  };
}

const sysEnvCache = new Map<string, Promise<SysEnv>>();

/** Cached per workspace root — one probe per project per process. */
export function probeSystemEnv(cwd: string): Promise<SysEnv> {
  let p = sysEnvCache.get(cwd);
  if (!p) {
    p = probeSystemEnvUncached(cwd);
    sysEnvCache.set(cwd, p);
  }
  return p;
}

/** Pure, compact, English (system-prompt language) — ≤6 lines. */
export function formatSysEnv(e: SysEnv): string {
  const lines: string[] = ["\n\n# SYSTEM ENVIRONMENT (probed at session start — trust this, do not re-check)"];
  const shellLaw =
    e.shellLine === "cmd.exe"
      ? "cmd.exe (double quotes only; no $() or '…' quoting; ls/grep may exist via Git — check before assuming)"
      : e.shellLine;
  lines.push(`- OS: ${e.osLine}${e.desktopLine ? ` · desktop: ${e.desktopLine}` : ""} · shell: ${shellLaw}`);
  const parts = [`node: ${e.nodeVersion}`, `git: ${e.gitVersion ?? "NOT FOUND (git commands will fail)"}`];
  lines.push(`- ${parts.join(" · ")}`);
  lines.push(`- ${formatPythonInfo(e.python)}${e.pipLine ? ` · ${e.pipLine} via <python> -m pip` : ""}`);
  lines.push(`- workspace: ${e.cwd}`);
  return lines.join("\n");
}
