/* ── A5 — Python interpreter resolution ─────────────────────────────
 * The agent assumed bare `python` — live projects with a .venv got
 * system-interpreter runs (wrong deps, "ModuleNotFoundError" chases) and
 * machines without `python` on PATH burned a round per attempt. Resolution
 * order: project venv → `python` → `py -3` (Windows launcher) / `python3`.
 *
 * Mechanical effect (no command rewriting — signatures stay stable): a
 * resolved VENV prepends its Scripts/bin dir to PATH and sets VIRTUAL_ENV,
 * so bare python/pip/pytest from the model resolve into the venv exactly
 * like an activated environment. pySyntaxCheck and other OUR-side spawns
 * point at the venv interpreter directly. The decision functions are pure
 * and tested in pyenv.test.cjs. */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface PythonInfo {
  /** absolute interpreter path (venv) or bare command as found on PATH */
  exe: string;
  /** argv prefix for OUR spawns: [] normally, ["-3"] for the py launcher */
  args: string[];
  /** "venv" | "path" | "py-launcher" */
  source: "venv" | "path" | "py-launcher";
  /** reported version string (e.g. "3.11.4"), "" if unknown */
  version: string;
  /** venv root directory when source === "venv" */
  venvDir?: string;
}

/** venv interpreter paths in preference order (.venv wins over venv). */
export function venvCandidates(cwd: string, platform: string = process.platform): string[] {
  const rel =
    platform === "win32"
      ? [
          [".venv", "Scripts", "python.exe"],
          ["venv", "Scripts", "python.exe"],
        ]
      : [
          [".venv", "bin", "python"],
          ["venv", "bin", "python"],
        ];
  return rel.map((segs) => path.join(cwd, ...segs));
}

/** Pure decision: the venv interpreter to use for `cwd`, or null. */
export function choosePython(cwd: string, exists: (p: string) => boolean, platform: string = process.platform): string | null {
  for (const cand of venvCandidates(cwd, platform)) if (exists(cand)) return cand;
  return null;
}

/** The PATH dir to prepend for an activated-style venv (Scripts on Windows). */
export function venvPathDir(venvDir: string, platform: string = process.platform): string {
  return platform === "win32" ? path.join(venvDir, "Scripts") : path.join(venvDir, "bin");
}

function probeVersion(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((res) => {
    try {
      execFile(
        cmd,
        [...args, "-c", "import sys;print(sys.version.split()[0])"],
        { timeout: 4000, windowsHide: true, maxBuffer: 64 * 1024 },
        (err, stdout) => {
          const v = String(stdout || "").trim();
          res(!err && /^\d+\.\d+/.test(v) ? v : null);
        },
      );
    } catch {
      res(null);
    }
  });
}

async function detectPythonUncached(cwd: string): Promise<PythonInfo | null> {
  // 1) project venv — absolute exe, no PATH games
  const venvPy = choosePython(cwd, (p) => fs.existsSync(p));
  if (venvPy) {
    const version = (await probeVersion(venvPy, [])) ?? "";
    return {
      exe: venvPy,
      args: [],
      source: "venv",
      version,
      venvDir: path.dirname(path.dirname(venvPy)),
    };
  }
  // 2) plain `python` on PATH
  const plain = await probeVersion("python", []);
  if (plain) return { exe: "python", args: [], source: "path", version: plain };
  // 3) fallbacks: Windows py launcher / POSIX python3
  if (process.platform === "win32") {
    const py3 = await probeVersion("py", ["-3"]);
    if (py3) return { exe: "py", args: ["-3"], source: "py-launcher", version: py3 };
  } else {
    const py3 = await probeVersion("python3", []);
    if (py3) return { exe: "python3", args: [], source: "path", version: py3 };
  }
  return null;
}

const pyCache = new Map<string, Promise<PythonInfo | null>>();

/** Cached per workspace root — the first call probes (~≤4s worst case,
 *  typically <200ms), later calls resolve instantly. */
export function detectPython(cwd: string): Promise<PythonInfo | null> {
  let p = pyCache.get(cwd);
  if (!p) {
    p = detectPythonUncached(cwd);
    pyCache.set(cwd, p);
  }
  return p;
}

/** One-line awareness for the system prompt (A2 injects it; pure). */
export function formatPythonInfo(py: PythonInfo | null): string {
  if (!py) return "python: NOT FOUND on PATH — python commands will fail; on Windows try `py -3`, or install Python";
  if (py.source === "venv")
    return `python: project venv ${py.version || "(version unknown)"} — bare python/pip/pytest resolve into ${py.venvDir} (already on PATH)`;
  if (py.source === "py-launcher")
    return `python: NOT on PATH — use the launcher instead: py -3 (${py.version}); bare \`python\` fails here`;
  return `python: system ${py.version} (${py.exe})`;
}
