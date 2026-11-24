/* ── LIGHTWEIGHT STATIC DIAGNOSTICS ENGINE ──────────────────────────────
 * Fast, read-only, zero-side-effect syntax & type checking across:
 *   - TypeScript (.ts/.tsx/.mts/.cts): local/vendored/PATH `tsc --noEmit`
 *   - Python (.py): ruff error-only rules or in-memory `compile()` (no .pyc)
 *   - JavaScript (.js/.mjs/.cjs): `node --check`
 *   - JSON (.json): in-process `JSON.parse`
 *
 * Used both as same-round post-write/edit feedback AND by the read-only
 * `diagnostics` tool (safe in PARALLEL_READONLY_TOOLS). Never downloads
 * packages, never modifies files, and degrades silently if a checker is
 * absent on the host. */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

export interface PythonExe {
  exe: string;
  args?: string[];
}

export interface DiagnosticsEnv {
  detectPython: (cwd: string) => Promise<PythonExe | null>;
  hasRuff: () => Promise<boolean>;
}

export interface TscRunner {
  exe: string;
  argsPrefix: string[];
}

export interface TsCheckResult {
  ok: boolean;
  checker: string;
  errors: string[];
  targetErrors: string[];
  otherErrors: string[];
}

export interface FileDiagnosticResult {
  checker: string;
  ok: boolean;
  issues: string[];
}

const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const JS_EXTS = new Set([".js", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  "__pycache__",
  ".pytest_cache",
  ".venv",
  "venv",
  ".canagent",
  ".tools",
]);

let cachedGlobalTsc: Promise<TscRunner | null> | null = null;

function normSep(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

/** Walk upward from startDir up to rootDir (inclusive) looking for tsconfig.json. */
export function findTsConfig(startDir: string, rootDir: string): string | null {
  const rootAbs = path.resolve(rootDir);
  const rootLower = normSep(rootAbs);
  let cur = path.resolve(startDir);
  for (let i = 0; i < 16; i++) {
    const candidate = path.join(cur, "tsconfig.json");
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
    if (normSep(cur) === rootLower) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    if (!normSep(parent).startsWith(rootLower)) break;
    cur = parent;
  }
  return null;
}

function findLocalTscScript(startDir: string, rootDir: string): string | null {
  const rootLower = normSep(rootDir);
  let cur = path.resolve(startDir);
  for (let i = 0; i < 10; i++) {
    for (const rel of [
      path.join("node_modules", "typescript", "bin", "tsc"),
      path.join(".tools", "typescript", "bin", "tsc"),
    ]) {
      const p = path.join(cur, rel);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
    if (normSep(cur) === rootLower) break;
    const parent = path.dirname(cur);
    if (parent === cur || !normSep(parent).startsWith(rootLower)) break;
    cur = parent;
  }
  return null;
}

function probeGlobalTsc(): Promise<TscRunner | null> {
  if (!cachedGlobalTsc) {
    cachedGlobalTsc = new Promise<TscRunner | null>((resolve) => {
      const cmd = process.platform === "win32" ? "where" : "which";
      execFile(cmd, ["tsc"], { timeout: 2500, windowsHide: true }, (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const first = String(stdout || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean);
        if (!first) {
          resolve(null);
          return;
        }
        if (process.platform === "win32") {
          // Standard npm global layout: <dir>\tsc.cmd → <dir>\node_modules\typescript\bin\tsc
          const sibling = path.join(path.dirname(first), "node_modules", "typescript", "bin", "tsc");
          if (fs.existsSync(sibling)) {
            resolve({ exe: process.execPath, argsPrefix: [sibling] });
            return;
          }
          resolve({ exe: process.env.ComSpec || "cmd.exe", argsPrefix: ["/d", "/s", "/c", "tsc"] });
          return;
        }
        resolve({ exe: first, argsPrefix: [] });
      });
    });
  }
  return cachedGlobalTsc;
}

export async function findTscRunner(projectDir: string, rootDir: string): Promise<TscRunner | null> {
  const local = findLocalTscScript(projectDir, rootDir);
  if (local) return { exe: process.execPath, argsPrefix: [local] };
  const globalTsc = await probeGlobalTsc();
  if (globalTsc) return globalTsc;
  // Last-resort fallback: CanAgent's own vendored TypeScript compiler (if present)
  const bundled = path.resolve(__dirname, "..", "..", ".tools", "typescript", "bin", "tsc");
  if (fs.existsSync(bundled)) return { exe: process.execPath, argsPrefix: [bundled] };
  return null;
}

const TS_DIAG_RE = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s*(.+)$/;

/** Run `tsc --noEmit --pretty false -p <tsConfigPath>` without writing any files. */
export async function runTypeScriptCheck(
  tsConfigPath: string,
  rootDir: string,
  targetAbs?: string,
): Promise<TsCheckResult | null> {
  const projectDir = path.dirname(tsConfigPath);
  const runner = await findTscRunner(projectDir, rootDir);
  if (!runner) return null;

  const args = [...runner.argsPrefix, "--noEmit", "--pretty", "false", "-p", tsConfigPath];
  return new Promise<TsCheckResult>((resolve) => {
    execFile(
      runner.exe,
      args,
      { cwd: projectDir, timeout: 12_000, windowsHide: true, maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        const combined = `${String(stdout || "")}\n${String(stderr || "")}`.trim();
        if (!err) {
          resolve({ ok: true, checker: "tsc --noEmit", errors: [], targetErrors: [], otherErrors: [] });
          return;
        }
        const lines = combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const errors: string[] = [];
        const targetErrors: string[] = [];
        const otherErrors: string[] = [];
        const targetNorm = targetAbs ? normSep(targetAbs) : null;

        for (const line of lines) {
          const m = TS_DIAG_RE.exec(line);
          if (!m) continue;
          const fileAbs = path.resolve(projectDir, m[1]);
          const rel = path.relative(rootDir, fileAbs).replace(/\\/g, "/");
          const formatted = `${rel}:${m[2]}:${m[3]} ${m[4]}: ${m[5]}`;
          errors.push(formatted);
          if (targetNorm && normSep(fileAbs) === targetNorm) targetErrors.push(formatted);
          else otherErrors.push(formatted);
        }

        // Fallback if tsc failed with a config/global error line (no file(line,col) prefix)
        if (errors.length === 0 && lines.length > 0) {
          const fallback = lines.slice(0, 6).join("\n");
          errors.push(fallback);
          otherErrors.push(fallback);
        }

        resolve({ ok: false, checker: "tsc --noEmit", errors, targetErrors, otherErrors });
      },
    );
  });
}

/** Concise same-round post-write/edit diagnostic note for TypeScript files. */
export async function formatPostEditTsDiagnostic(abs: string, cwd: string): Promise<string | null> {
  const ext = path.extname(abs).toLowerCase();
  if (!TS_EXTS.has(ext)) return null;
  const tsConfig = findTsConfig(path.dirname(abs), cwd);
  if (!tsConfig) return null;
  const res = await runTypeScriptCheck(tsConfig, cwd, abs);
  if (!res || res.ok) return null;

  const lines: string[] = [];
  if (res.targetErrors.length > 0) {
    lines.push(...res.targetErrors.slice(0, 8));
    if (res.targetErrors.length > 8) lines.push(`  …+${res.targetErrors.length - 8} more in this file`);
  }
  if (res.otherErrors.length > 0) {
    const cap = res.targetErrors.length > 0 ? 3 : 6;
    lines.push(...res.otherErrors.slice(0, cap));
    if (res.otherErrors.length > cap) lines.push(`  …+${res.otherErrors.length - cap} more across project`);
  }
  if (lines.length === 0) return null;
  return (
    `NOTE: saved, but tsc --noEmit reported ${res.errors.length} TypeScript error(s):\n` +
    lines.join("\n") +
    `\nFix these type errors with edit NOW — IGNORE only if you are mid-way through a multi-file refactor.`
  );
}

/** Run static diagnostics on a single file (read-only, zero emitted artifacts). */
export async function runFileDiagnostics(
  abs: string,
  cwd: string,
  env: DiagnosticsEnv,
): Promise<FileDiagnosticResult | null> {
  const ext = path.extname(abs).toLowerCase();

  if (TS_EXTS.has(ext)) {
    const tsConfig = findTsConfig(path.dirname(abs), cwd);
    if (!tsConfig) {
      return { checker: "tsc", ok: true, issues: ["(no tsconfig.json found — skipped tsc --noEmit)"] };
    }
    const res = await runTypeScriptCheck(tsConfig, cwd, abs);
    if (!res) {
      return { checker: "tsc", ok: true, issues: ["(tsc not installed locally or on PATH — skipped)"] };
    }
    const relevant = res.targetErrors.length > 0 ? res.targetErrors : res.errors;
    return { checker: res.checker, ok: res.ok, issues: relevant.slice(0, 20) };
  }

  if (ext === ".json") {
    try {
      JSON.parse(fs.readFileSync(abs, "utf8"));
      return { checker: "JSON.parse", ok: true, issues: [] };
    } catch (e) {
      return { checker: "JSON.parse", ok: false, issues: [String((e as Error).message).slice(0, 300)] };
    }
  }

  if (JS_EXTS.has(ext)) {
    const errText = await new Promise<string | null>((resolve) => {
      execFile(
        process.execPath,
        ["--check", abs],
        { timeout: 8000, windowsHide: true, maxBuffer: 64 * 1024 },
        (err, _stdout, stderr) => {
          resolve(err ? String(stderr || err.message).trim().slice(0, 600) : null);
        },
      );
    });
    return { checker: "node --check", ok: !errText, issues: errText ? [errText] : [] };
  }

  if (ext === ".py") {
    if (await env.hasRuff()) {
      const out = await new Promise<string | null>((resolve) => {
        execFile(
          "ruff",
          ["check", "--select", "E9,F63,F7,F82,F821", "--quiet", abs],
          { timeout: 8000, windowsHide: true, cwd, maxBuffer: 64 * 1024 },
          (err, stdout, stderr) => {
            const text = String(stdout || stderr || "").trim();
            resolve(err && text ? text.slice(0, 1000) : null);
          },
        );
      });
      return { checker: "ruff (E9/F63/F7/F82)", ok: !out, issues: out ? out.split(/\r?\n/) : [] };
    }
    const py = await env.detectPython(cwd);
    if (!py) return { checker: "python", ok: true, issues: ["(python/ruff unavailable — skipped)"] };
    const out = await new Promise<string | null>((resolve) => {
      execFile(
        py.exe,
        [
          ...(py.args ?? []),
          "-c",
          "import sys; src=open(sys.argv[1],encoding='utf-8-sig',errors='replace').read(); compile(src, sys.argv[1], 'exec')",
          abs,
        ],
        { timeout: 10_000, windowsHide: true, maxBuffer: 64 * 1024 },
        (err, _stdout, stderr) => {
          if (!err) { resolve(null); return; }
          const text = String(stderr || err.message).trim();
          const at = /File "([^"]+)", line (\d+)/.exec(text);
          const why = /(?:SyntaxError|IndentationError|ValueError)[^\n]*/.exec(text)?.[0] ?? "compile failed";
          resolve(at ? `line ${at[2]}: ${why}` : text.slice(0, 400));
        },
      );
    });
    return { checker: "python compile()", ok: !out, issues: out ? [out] : [] };
  }

  return null;
}

function collectFilesByExt(dir: string, exts: Set<string>, limit: number): string[] {
  const found: string[] = [];
  const stack: Array<{ d: string; depth: number }> = [{ d: dir, depth: 0 }];
  while (stack.length > 0 && found.length < limit) {
    const { d, depth } = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (found.length >= limit) break;
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name) && depth < 5) {
          stack.push({ d: path.join(d, ent.name), depth: depth + 1 });
        }
      } else if (ent.isFile()) {
        if (exts.has(path.extname(ent.name).toLowerCase())) {
          found.push(path.join(d, ent.name));
        }
      }
    }
  }
  return found;
}

/** Auto-detect and run lightweight read-only project diagnostics in targetDir. */
export async function runWorkspaceDiagnostics(
  targetDir: string,
  cwd: string,
  env: DiagnosticsEnv,
): Promise<string> {
  const sections: string[] = [];
  let totalIssues = 0;

  // 1. TypeScript (if tsconfig.json exists in targetDir or upward inside cwd)
  const tsConfig = findTsConfig(targetDir, cwd);
  if (tsConfig) {
    const tsRes = await runTypeScriptCheck(tsConfig, cwd);
    if (tsRes) {
      if (tsRes.ok) {
        sections.push(`[TypeScript — ${tsRes.checker}] CLEAN (0 errors)`);
      } else {
        totalIssues += tsRes.errors.length;
        const shown = tsRes.errors.slice(0, 25);
        const more = tsRes.errors.length > shown.length ? `\n…+${tsRes.errors.length - shown.length} more` : "";
        sections.push(`[TypeScript — ${tsRes.checker}] ${tsRes.errors.length} error(s):\n${shown.join("\n")}${more}`);
      }
    }
  }

  // 2. Python files (in-memory compile or ruff error-only — never emits .pyc)
  const pyFiles = collectFilesByExt(targetDir, new Set([".py"]), 80);
  if (pyFiles.length > 0) {
    if (await env.hasRuff()) {
      const out = await new Promise<string | null>((resolve) => {
        execFile(
          "ruff",
          ["check", "--select", "E9,F63,F7,F82,F821", "--quiet", targetDir],
          { timeout: 10_000, windowsHide: true, cwd, maxBuffer: 128 * 1024 },
          (err, stdout, stderr) => {
            const text = String(stdout || stderr || "").trim();
            resolve(err && text ? text : null);
          },
        );
      });
      if (!out) {
        sections.push(`[Python — ruff E9/F63/F7/F82] CLEAN (${pyFiles.length} file(s), 0 errors)`);
      } else {
        const lines = out.split(/\r?\n/).filter(Boolean);
        totalIssues += lines.length;
        sections.push(`[Python — ruff E9/F63/F7/F82] ${lines.length} issue(s):\n${lines.slice(0, 25).join("\n")}`);
      }
    } else {
      const py = await env.detectPython(cwd);
      if (py) {
        const script =
          "import sys, os\n" +
          "errs = []\n" +
          "for p in sys.argv[1:]:\n" +
          "    try:\n" +
          "        src = open(p, encoding='utf-8-sig', errors='replace').read()\n" +
          "        compile(src, p, 'exec')\n" +
          "    except Exception as e:\n" +
          "        ln = getattr(e, 'lineno', '?')\n" +
          "        errs.append(f'{p}:{ln}: {type(e).__name__}: {e}')\n" +
          "if errs:\n" +
          "    print('\\n'.join(errs))\n" +
          "    sys.exit(1)\n";
        const out = await new Promise<string | null>((resolve) => {
          execFile(
            py.exe,
            [...(py.args ?? []), "-c", script, ...pyFiles],
            { timeout: 12_000, windowsHide: true, cwd, maxBuffer: 128 * 1024 },
            (err, stdout, stderr) => {
              if (!err) { resolve(null); return; }
              resolve(String(stdout || stderr || err.message).trim());
            },
          );
        });
        if (!out) {
          sections.push(`[Python — compile()] CLEAN (${pyFiles.length} file(s), 0 errors)`);
        } else {
          const lines = out.split(/\r?\n/).filter(Boolean).map((l) => {
            const relPrefix = path.resolve(cwd) + path.sep;
            return l.startsWith(relPrefix) ? l.slice(relPrefix.length).replace(/\\/g, "/") : l;
          });
          totalIssues += lines.length;
          sections.push(`[Python — compile()] ${lines.length} error(s):\n${lines.slice(0, 25).join("\n")}`);
        }
      }
    }
  }

  // 3. JavaScript files (node --check) when not a pure TS project
  const jsFiles = collectFilesByExt(targetDir, JS_EXTS, 30);
  if (jsFiles.length > 0 && !tsConfig) {
    const jsErrors: string[] = [];
    for (const jf of jsFiles) {
      const errText = await new Promise<string | null>((resolve) => {
        execFile(
          process.execPath,
          ["--check", jf],
          { timeout: 6000, windowsHide: true, maxBuffer: 64 * 1024 },
          (err, _stdout, stderr) => {
            resolve(err ? String(stderr || err.message).trim().split(/\r?\n/).slice(0, 4).join(" | ") : null);
          },
        );
      });
      if (errText) {
        const rel = path.relative(cwd, jf).replace(/\\/g, "/");
        jsErrors.push(`${rel}: ${errText}`);
      }
    }
    if (jsErrors.length === 0) {
      sections.push(`[JavaScript — node --check] CLEAN (${jsFiles.length} file(s), 0 errors)`);
    } else {
      totalIssues += jsErrors.length;
      sections.push(`[JavaScript — node --check] ${jsErrors.length} error(s):\n${jsErrors.slice(0, 20).join("\n")}`);
    }
  }

  if (sections.length === 0) {
    return `DIAGNOSTICS: no supported TypeScript/Python/JavaScript sources detected in ${path.relative(cwd, targetDir) || "."}.`;
  }
  const header = totalIssues === 0
    ? "DIAGNOSTICS CLEAN — 0 static errors found (static syntax/type check only — does NOT test runtime behavior; run unit tests or execute the code to verify logic):"
    : `DIAGNOSTICS FOUND ${totalIssues} STATIC ISSUE(S):`;
  return `${header}\n${sections.join("\n\n")}`;
}
