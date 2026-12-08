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

/** Deep RCA Phase 2: zero-execution Python static checker (stdlib only).
 *  Verifies:
 *   1) Syntax & compile validity (`ast.parse` + `compile`)
 *   2) Stdlib submodule existence (`import tkinter.filedield` -> ModuleNotFoundError)
 *   3) Local workspace module & `from <local_mod> import <symbol>` AST verification
 *      (catches API drift like `from neural_network.datasets import generate_xor_data`
 *      the same round a file is saved — never executes user code and never
 *      false-positives on uninstalled 3rd-party packages or `try/except`/`TYPE_CHECKING`). */
const PY_STATIC_CHECK_SCRIPT = `
import ast, importlib.util, os, sys

cwd = os.path.abspath(sys.argv[1])
files = [os.path.abspath(p) for p in sys.argv[2:]]
stdlib_names = set(getattr(sys, "stdlib_module_names", ()))
sym_cache = {}

def rel_label(p):
    try:
        r = os.path.relpath(p, cwd).replace("\\\\", "/")
        return r if not r.startswith("..") else p
    except Exception:
        return p

def search_roots(file_path):
    roots = []
    fdir = os.path.dirname(file_path)
    for d in (cwd, os.path.join(cwd, "src"), fdir):
        if d and os.path.isdir(d) and d not in roots:
            roots.append(d)
    # Also include intermediate parent dirs between fdir and cwd
    cur = fdir
    for _ in range(5):
        parent = os.path.dirname(cur)
        if not parent or parent == cur:
            break
        if os.path.abspath(parent).startswith(cwd) and parent not in roots:
            roots.append(parent)
        cur = parent
    return roots

def has_local_top(top, roots):
    for r in roots:
        if os.path.isfile(os.path.join(r, top + ".py")):
            return r
        pkg_dir = os.path.join(r, top)
        if os.path.isdir(pkg_dir):
            if os.path.isfile(os.path.join(pkg_dir, "__init__.py")):
                return r
            try:
                if any(f.endswith(".py") for f in os.listdir(pkg_dir)):
                    return r
            except OSError:
                pass
    return None

def resolve_local_module(mod_name, roots):
    parts = [p for p in mod_name.split(".") if p]
    if not parts:
        return None, None
    for r in roots:
        base = os.path.join(r, *parts)
        if os.path.isfile(base + ".py"):
            return base + ".py", None
        if os.path.isdir(base):
            init_py = os.path.join(base, "__init__.py")
            if os.path.isfile(init_py):
                return init_py, base
            return None, base
    return None, None

def resolve_relative_module(file_path, level, mod_name):
    base_dir = os.path.dirname(file_path)
    for _ in range(max(0, level - 1)):
        base_dir = os.path.dirname(base_dir)
    parts = [p for p in (mod_name or "").split(".") if p]
    target = os.path.join(base_dir, *parts) if parts else base_dir
    if parts and os.path.isfile(target + ".py"):
        return target + ".py", None
    if os.path.isdir(target):
        init_py = os.path.join(target, "__init__.py")
        if os.path.isfile(init_py):
            return init_py, target
        return None, target
    return None, None

def collect_ast_symbols(py_path):
    if py_path in sym_cache:
        return sym_cache[py_path]
    try:
        src = open(py_path, encoding="utf-8-sig", errors="replace").read()
        tree = ast.parse(src, filename=py_path)
    except Exception:
        sym_cache[py_path] = (set(), True)  # parse error -> don't pile symbol errors
        return sym_cache[py_path]
    syms = set()
    dynamic = False
    def add_target(t):
        if isinstance(t, ast.Name):
            syms.add(t.id)
        elif isinstance(t, (ast.Tuple, ast.List)):
            for e in t.elts:
                add_target(e)
    def scan_body(stmts):
        nonlocal dynamic
        for st in stmts:
            if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                syms.add(st.name)
                if st.name == "__getattr__":
                    dynamic = True
            elif isinstance(st, ast.Assign):
                for t in st.targets:
                    add_target(t)
            elif isinstance(st, ast.AnnAssign):
                add_target(st.target)
            elif isinstance(st, ast.Import):
                for al in st.names:
                    syms.add(al.asname or al.name.split(".")[0])
            elif isinstance(st, ast.ImportFrom):
                for al in st.names:
                    if al.name == "*":
                        dynamic = True
                    else:
                        syms.add(al.asname or al.name)
            elif isinstance(st, (ast.If, ast.With, ast.AsyncWith, ast.Try)):
                scan_body(getattr(st, "body", []))
                scan_body(getattr(st, "orelse", []))
                for h in getattr(st, "handlers", []):
                    scan_body(getattr(h, "body", []))
                scan_body(getattr(st, "finalbody", []))
    scan_body(tree.body)
    sym_cache[py_path] = (syms, dynamic)
    return sym_cache[py_path]

def is_type_checking_if(node):
    t = node.test
    if isinstance(t, ast.Name) and t.id == "TYPE_CHECKING":
        return True
    if isinstance(t, ast.Attribute) and t.attr == "TYPE_CHECKING":
        return True
    return False

def iter_unconditional_imports(stmts):
    for st in stmts:
        if isinstance(st, (ast.Import, ast.ImportFrom)):
            yield st
        elif isinstance(st, ast.Try):
            # Imports inside try/except are intentionally optional/fallback
            continue
        elif isinstance(st, ast.If):
            if is_type_checking_if(st):
                continue
            yield from iter_unconditional_imports(st.body)
            yield from iter_unconditional_imports(st.orelse)
        elif isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            yield from iter_unconditional_imports(st.body)

errs = []
for p in files:
    label = rel_label(p)
    try:
        src = open(p, encoding="utf-8-sig", errors="replace").read()
        tree = ast.parse(src, filename=p)
        compile(src, p, "exec")
    except Exception as e:
        ln = getattr(e, "lineno", "?")
        errs.append(f"{label}:{ln}: {type(e).__name__}: {e}")
        continue

    roots = search_roots(p)
    for node in iter_unconditional_imports(tree.body):
        if isinstance(node, ast.Import):
            for al in node.names:
                name = al.name
                parts = name.split(".")
                top = parts[0]
                if len(parts) > 1:
                    if has_local_top(top, roots):
                        f_hit, d_hit = resolve_local_module(name, roots)
                        if not f_hit and not d_hit:
                            errs.append(f"{label}:{node.lineno}: ModuleNotFoundError: local module '{name}' not found")
                    elif top in stdlib_names:
                        try:
                            sp = importlib.util.find_spec(name)
                        except (ModuleNotFoundError, ImportError, ValueError):
                            sp = None
                        if sp is None:
                            errs.append(f"{label}:{node.lineno}: ModuleNotFoundError: stdlib module '{name}' does not exist")
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if node.level > 0:
                f_hit, d_hit = resolve_relative_module(p, node.level, mod)
                if not f_hit and not d_hit:
                    errs.append(f"{label}:{node.lineno}: ModuleNotFoundError: relative import '{'.' * node.level}{mod}' not found")
                    continue
                if f_hit:
                    syms, dynamic = collect_ast_symbols(f_hit)
                    if not dynamic:
                        for al in node.names:
                            if al.name == "*":
                                continue
                            sub_ok = d_hit and (
                                os.path.isfile(os.path.join(d_hit, al.name + ".py")) or
                                os.path.isdir(os.path.join(d_hit, al.name))
                            )
                            if al.name not in syms and not sub_ok:
                                avail = ", ".join(sorted(s for s in syms if not s.startswith("_"))[:8])
                                hint = f" (available: {avail})" if avail else ""
                                errs.append(f"{label}:{node.lineno}: ImportError: cannot import name '{al.name}' from '{'.' * node.level}{mod}'{hint}")
            elif mod:
                parts = mod.split(".")
                top = parts[0]
                if has_local_top(top, roots):
                    f_hit, d_hit = resolve_local_module(mod, roots)
                    if not f_hit and not d_hit:
                        errs.append(f"{label}:{node.lineno}: ModuleNotFoundError: local module '{mod}' not found")
                        continue
                    if f_hit:
                        syms, dynamic = collect_ast_symbols(f_hit)
                        if not dynamic:
                            for al in node.names:
                                if al.name == "*":
                                    continue
                                sub_ok = d_hit and (
                                    os.path.isfile(os.path.join(d_hit, al.name + ".py")) or
                                    os.path.isdir(os.path.join(d_hit, al.name))
                                )
                                if al.name not in syms and not sub_ok:
                                    avail = ", ".join(sorted(s for s in syms if not s.startswith("_"))[:8])
                                    hint = f" (available: {avail})" if avail else ""
                                    errs.append(f"{label}:{node.lineno}: ImportError: cannot import name '{al.name}' from '{mod}'{hint}")
                elif top in stdlib_names and len(parts) > 1:
                    try:
                        sp = importlib.util.find_spec(mod)
                    except (ModuleNotFoundError, ImportError, ValueError):
                        sp = None
                    if sp is None:
                        errs.append(f"{label}:{node.lineno}: ModuleNotFoundError: stdlib module '{mod}' does not exist")

if errs:
    print("\\n".join(errs[:40]))
    sys.exit(1)
`;

/** Run zero-execution Python AST syntax + stdlib/local import & symbol checks.
 *  Returns list of issue lines (empty when clean). */
export async function runPythonStaticCheck(
  files: string[],
  cwd: string,
  py: PythonExe,
): Promise<string[]> {
  if (!files.length) return [];
  return new Promise<string[]>((resolve) => {
    execFile(
      py.exe,
      [...(py.args ?? []), "-c", PY_STATIC_CHECK_SCRIPT, cwd, ...files],
      { timeout: 12_000, windowsHide: true, cwd, maxBuffer: 128 * 1024 },
      (err, stdout, stderr) => {
        if (!err) {
          resolve([]);
          return;
        }
        const raw = String(stdout || stderr || err.message).trim();
        const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        resolve(lines.slice(0, 30));
      },
    );
  });
}

/** Concise same-round post-write/edit diagnostic note for Python files (syntax
 *  + broken stdlib submodules + broken local workspace imports/symbols). */
export async function formatPostEditPyDiagnostic(
  abs: string,
  cwd: string,
  py: PythonExe,
): Promise<string | null> {
  const issues = await runPythonStaticCheck([abs], cwd, py);
  if (!issues.length) return null;
  // Preserve exact legacy py-compile syntax message contract (linenum.test.cjs)
  const synMatch = /^.+?:(\d+|\?):\s*((?:SyntaxError|IndentationError|ValueError)[^\n]*)$/.exec(issues[0]);
  if (synMatch) {
    return `NOTE: saved, but python py-compile FAILED (line ${synMatch[1]}: ${synMatch[2]}). Fix with edit NOW — this file cannot import until it parses. IGNORE if you are mid-way through split writes.`;
  }
  const shown = issues.slice(0, 8);
  const more = issues.length > shown.length ? `\n  …+${issues.length - shown.length} more` : "";
  return (
    `NOTE: saved, but Python static/import check FAILED (${issues.length} issue(s)):\n` +
    shown.join("\n") +
    more +
    `\nFix these syntax/import issues NOW with edit — this file will crash on import otherwise. IGNORE only if you are mid-way through split writes or creating the target module next.`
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
    const issues: string[] = [];
    const checkers: string[] = [];
    if (await env.hasRuff()) {
      checkers.push("ruff");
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
      if (out) issues.push(...out.split(/\r?\n/).filter(Boolean));
    }
    const py = await env.detectPython(cwd);
    if (py) {
      checkers.push("python AST/import");
      const pyIssues = await runPythonStaticCheck([abs], cwd, py);
      for (const line of pyIssues) {
        if (!issues.includes(line)) issues.push(line);
      }
    }
    if (checkers.length === 0) {
      return { checker: "python", ok: true, issues: ["(python/ruff unavailable — skipped)"] };
    }
    return { checker: checkers.join(" + "), ok: issues.length === 0, issues: issues.slice(0, 25) };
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

  // 2. Python files (ruff error-only + zero-execution AST/import check — never emits .pyc)
  const pyFiles = collectFilesByExt(targetDir, new Set([".py"]), 80);
  if (pyFiles.length > 0) {
    const pyIssues: string[] = [];
    const pyCheckers: string[] = [];
    if (await env.hasRuff()) {
      pyCheckers.push("ruff E9/F63/F7/F82");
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
      if (out) pyIssues.push(...out.split(/\r?\n/).filter(Boolean));
    }
    const py = await env.detectPython(cwd);
    if (py) {
      pyCheckers.push("AST/import");
      const astIssues = await runPythonStaticCheck(pyFiles, cwd, py);
      for (const l of astIssues) {
        if (!pyIssues.includes(l)) pyIssues.push(l);
      }
    }
    if (pyCheckers.length > 0) {
      const label = pyCheckers.join(" + ");
      if (pyIssues.length === 0) {
        sections.push(`[Python — ${label}] CLEAN (${pyFiles.length} file(s), 0 errors)`);
      } else {
        totalIssues += pyIssues.length;
        sections.push(`[Python — ${label}] ${pyIssues.length} issue(s):\n${pyIssues.slice(0, 25).join("\n")}`);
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

/** Fast, targeted pre-delivery static & import health check scoped ONLY to the
 *  source files created/modified in the current turn (Deep RCA Phase 2).
 *  Catches broken stdlib submodules (`tkinter.filedield`), broken cross-file
 *  local imports after a refactor, JS syntax errors, and TS errors in one shot
 *  without scanning unrelated workspace files. */
export async function checkMutatedFilesStaticHealth(
  absPaths: Iterable<string>,
  cwd: string,
  env: DiagnosticsEnv,
): Promise<string[]> {
  const existing = [...absPaths]
    .map((p) => (path.isAbsolute(p) ? p : path.resolve(cwd, p)))
    .filter((p) => {
      try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
    });
  if (!existing.length) return [];

  const issues: string[] = [];

  // 1) Python files: single batched AST + stdlib/local import check
  const pyFiles = existing.filter((p) => path.extname(p).toLowerCase() === ".py").slice(0, 40);
  if (pyFiles.length > 0) {
    const py = await env.detectPython(cwd);
    if (py) {
      issues.push(...(await runPythonStaticCheck(pyFiles, cwd, py)));
    }
  }

  // 2) JavaScript files: node --check
  const jsFiles = existing.filter((p) => JS_EXTS.has(path.extname(p).toLowerCase())).slice(0, 20);
  for (const jf of jsFiles) {
    const errText = await new Promise<string | null>((resolve) => {
      execFile(
        process.execPath,
        ["--check", jf],
        { timeout: 6000, windowsHide: true, maxBuffer: 64 * 1024 },
        (err, _stdout, stderr) => {
          resolve(err ? String(stderr || err.message).trim().split(/\r?\n/).slice(0, 3).join(" | ") : null);
        },
      );
    });
    if (errText) {
      const rel = path.relative(cwd, jf).replace(/\\/g, "/");
      issues.push(`${rel}: ${errText}`);
    }
  }

  // 3) TypeScript files: single tsc --noEmit check if tsconfig.json exists
  const tsFiles = existing.filter((p) => TS_EXTS.has(path.extname(p).toLowerCase()));
  if (tsFiles.length > 0) {
    const tsConfig = findTsConfig(path.dirname(tsFiles[0]), cwd);
    if (tsConfig) {
      const tsRes = await runTypeScriptCheck(tsConfig, cwd);
      if (tsRes && !tsRes.ok) {
        issues.push(...tsRes.errors.slice(0, 15));
      }
    }
  }

  // 4) HTML completeness & local CSS/JS asset wiring check (SpaceX Session RCA):
  // Catch truncated HTML documents (missing closing </body> / </html>) and
  // sibling client JS/CSS files created in the same turn that were never linked
  // via <script src=...> or <link href=...> (zero subprocess cost, zero false
  // positives on Node/backend scripts or HTML partial templates).
  const htmlFiles = existing.filter((p) => /\.html?$/i.test(p)).slice(0, 15);
  if (htmlFiles.length > 0) {
    const fullHtmlDocs: Array<{ abs: string; rel: string; raw: string }> = [];
    for (const hf of htmlFiles) {
      let raw = "";
      try { raw = fs.readFileSync(hf, "utf8"); } catch { continue; }
      const rel = path.relative(cwd, hf).replace(/\\/g, "/");
      const isFullDoc = /(?:<!doctype\s+html\b|<html\b)/i.test(raw);
      if (!isFullDoc) continue;
      fullHtmlDocs.push({ abs: hf, rel, raw });
      const missingTags: string[] = [];
      if (/<body\b/i.test(raw) && !/<\/body\s*>/i.test(raw)) missingTags.push("</body>");
      if (!/<\/html\s*>/i.test(raw)) missingTags.push("</html>");
      if (missingTags.length > 0) {
        issues.push(
          `${rel}: incomplete/truncated HTML document — missing closing ${missingTags.join(" and ")} tag(s)`,
        );
      }
    }
    if (fullHtmlDocs.length > 0) {
      const allHtmlRaw = fullHtmlDocs.map((d) => d.raw).join("\n");
      const allJsSources = new Map<string, string>();
      for (const jf of jsFiles) {
        try { allJsSources.set(jf, fs.readFileSync(jf, "utf8")); } catch { /* ignore */ }
      }
      const isNodeOrServerScript = (src: string, rel: string): boolean =>
        /(?:^|\/)(?:tests?|__tests__|spec|scripts|server|backend|api)\/|(?:^|\/)(?:server|vite\.config|webpack\.config|jest\.config|eslint\.config|postcss\.config|tailwind\.config|rollup\.config|babel\.config)\./i.test(rel) ||
        /\.(?:test|spec|config)\.[^/]+$/i.test(rel) ||
        /(?:^|\/)_[^/]+$/.test(rel) ||
        /\b(?:require\s*\(|module\.exports\b|exports\.\w+\s*=|process\.(?:env|argv|exit|cwd)|from\s+['"]node:|createServer\s*\()/m.test(src);

      const cssFiles = existing.filter((p) => /\.css$/i.test(p)).slice(0, 15);
      const clientAssets: Array<{ abs: string; rel: string; kind: "script" | "stylesheet" }> = [];
      for (const jf of jsFiles) {
        const rel = path.relative(cwd, jf).replace(/\\/g, "/");
        const src = allJsSources.get(jf) ?? "";
        if (isNodeOrServerScript(src, rel)) continue;
        clientAssets.push({ abs: jf, rel, kind: "script" });
      }
      for (const cf of cssFiles) {
        const rel = path.relative(cwd, cf).replace(/\\/g, "/");
        if (/(?:^|\/)_[^/]+$/.test(rel)) continue;
        clientAssets.push({ abs: cf, rel, kind: "stylesheet" });
      }

      for (const asset of clientAssets) {
        const base = path.basename(asset.abs);
        const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const linkedInHtml =
          asset.kind === "script"
            ? new RegExp(`<script\\b[^>]*\\bsrc\\s*=\\s*["'][^"']*${escaped}(?:[?#][^"']*)?["']`, "i").test(allHtmlRaw)
            : new RegExp(`<link\\b[^>]*\\bhref\\s*=\\s*["'][^"']*${escaped}(?:[?#][^"']*)?["']`, "i").test(allHtmlRaw);
        if (linkedInHtml) continue;
        // Also allow assets imported by another client JS/CSS file (e.g. ES modules or @import)
        let importedBySibling = false;
        if (asset.kind === "script") {
          const baseNoExt = base.replace(/\.[^.]+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const importRe = new RegExp(`(?:from|import)\\s*\\(?\\s*["'][^"']*(?:${escaped}|${baseNoExt})["']`);
          for (const [otherPath, otherSrc] of allJsSources.entries()) {
            if (otherPath !== asset.abs && importRe.test(otherSrc)) {
              importedBySibling = true;
              break;
            }
          }
        } else {
          const cssImportRe = new RegExp(`@import\\s+(?:url\\()?["'][^"']*${escaped}["']`, "i");
          for (const cf of cssFiles) {
            if (cf === asset.abs) continue;
            try {
              if (cssImportRe.test(fs.readFileSync(cf, "utf8"))) {
                importedBySibling = true;
                break;
              }
            } catch { /* ignore */ }
          }
        }
        if (!importedBySibling) {
          const tagHint = asset.kind === "script" ? `<script src="${asset.rel}"></script>` : `<link rel="stylesheet" href="${asset.rel}">`;
          issues.push(
            `${fullHtmlDocs[0].rel}: created asset "${asset.rel}" is NOT linked in HTML — add ${tagHint}`,
          );
        }
      }
    }
  }

  return issues.slice(0, 25);
}
