/* ── B1 — TestMate: framework detection + correct commands ─────────────
 * The model hand-writes test commands and gets them wrong per platform
 * (bare `pytest` missing on PATH, `npm test` where only vitest exists,
 * `go test` without ./...). This module DETECTS the project's real test
 * setup from workspace markers (pure, tested in testmate.test.cjs) and
 * builds cmd.exe-safe commands. The run_tests tool executes them through
 * the full bash machinery (lint, UTF-8 env, venv, honest kill reporting).
 * Targeted mode maps a changed file to its related test files so the fast
 * loop stays fast; the full suite remains one call away. */
import * as path from "node:path";

export interface TestFramework {
  id: "pytest" | "python-runtests" | "npm-script" | "jest" | "vitest" | "go" | "cargo";
  /** FULL suite command (cmd.exe-safe: no POSIX syntax) */
  fullCommand: string;
  /** targeted command for specific test files (relative, double-quoted) */
  targetCommand: (files: string[]) => string;
  /** one-line provenance so the model trusts the detection */
  because: string;
}

/** Convert a repo-relative test file/dir path (e.g. `tests/admin_checks/tests.py`)
 *  into a dotted module label for `tests/runtests.py` (`admin_checks.tests`). */
export function toRuntestsLabel(target: string): string {
  return target
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^tests\//, "")
    .replace(/\/__init__\.py$/i, "")
    .replace(/\.py$/i, "")
    .replace(/\/+$/, "")
    .replace(/\//g, ".");
}

export interface FsProbe {
  exists: (relPath: string) => boolean;
  /** package.json parsed (or null when absent/unparsable) */
  packageJson: Record<string, unknown> | null;
  /** Optional check: does tests/ or test/ contain Python test_*.py / *_test.py files? */
  hasPyTests?: () => boolean;
}

/** Pure detection from workspace markers, in priority order. */
export function detectTestFramework(cwd: string, probe: FsProbe): TestFramework | null {
  void cwd;
  const pkg = probe.packageJson ?? {};
  const scripts = (pkg.scripts ?? {}) as Record<string, string>;
  const allDeps = {
    ...((pkg.dependencies ?? {}) as Record<string, unknown>),
    ...((pkg.devDependencies ?? {}) as Record<string, unknown>),
  };

  // 1a) Explicit pytest markers always win (unambiguous)
  const hasExplicitPytest =
    probe.exists("pytest.ini") ||
    probe.exists("conftest.py") ||
    probe.exists("tests/conftest.py");
  if (hasExplicitPytest) {
    return {
      id: "pytest",
      fullCommand: "python -m pytest -q",
      targetCommand: (files) => `python -m pytest -q ${files.map((f) => `"${f}"`).join(" ")}`,
      because: "pytest markers found (pytest.ini/conftest.py/tests layout)",
    };
  }
  // 1b) Custom Python test runner (e.g. Django's tests/runtests.py) — must beat
  //     the generic pyproject.toml + tests fallback so pytest isn't mis-invoked
  if (probe.exists("tests/runtests.py")) {
    return {
      id: "python-runtests",
      fullCommand: "python tests/runtests.py --parallel 1",
      targetCommand: (files) => {
        const labels = [...new Set(files.map(toRuntestsLabel).filter(Boolean))];
        return labels.length > 0
          ? `python tests/runtests.py --parallel 1 ${labels.map((l) => `"${l}"`).join(" ")}`
          : "python tests/runtests.py --parallel 1";
      },
      because: "tests/runtests.py runner found",
    };
  }
  // 1c) Standard Python layout: pyproject.toml / requirements.txt / setup.py / test_*.py + tests/
  const hasTestsDir = probe.exists("tests") || probe.exists("test");
  if (
    hasTestsDir &&
    (probe.exists("pyproject.toml") ||
      probe.exists("requirements.txt") ||
      probe.exists("setup.py") ||
      probe.exists("setup.cfg") ||
      probe.hasPyTests?.() === true)
  ) {
    return {
      id: "pytest",
      fullCommand: "python -m pytest -q",
      targetCommand: (files) => `python -m pytest -q ${files.map((f) => `"${f}"`).join(" ")}`,
      because: "Python project with tests/ directory found",
    };
  }
  // 2) JS runners — explicit devDependency beats the generic npm script
  if (allDeps.vitest) {
    return {
      id: "vitest",
      fullCommand: "npx vitest run",
      targetCommand: (files) => `npx vitest run ${files.map((f) => `"${f}"`).join(" ")}`,
      because: "vitest in package.json dependencies",
    };
  }
  if (allDeps.jest || (scripts.test && scripts.test.includes("jest"))) {
    return {
      id: "jest",
      fullCommand: "npx jest",
      targetCommand: (files) => `npx jest ${files.map((f) => `"${f}"`).join(" ")}`,
      because: "jest in package.json",
    };
  }
  if (typeof scripts.test === "string" && scripts.test.trim()) {
    return {
      id: "npm-script",
      fullCommand: "npm test",
      targetCommand: (files) => `npm test`,
      because: `package.json scripts.test = "${scripts.test.trim().slice(0, 40)}"`,
    };
  }
  // 3) Go / Rust
  if (probe.exists("go.mod")) {
    return {
      id: "go",
      fullCommand: "go test ./...",
      targetCommand: (files) => `go test ${files.map((f) => `"${path.posix.dirname(f.split(path.sep).join("/"))}"`).join(" ")}`,
      because: "go.mod found",
    };
  }
  if (probe.exists("Cargo.toml")) {
    return {
      id: "cargo",
      fullCommand: "cargo test",
      targetCommand: () => `cargo test`,
      because: "Cargo.toml found",
    };
  }
  return null;
}

/** Pure path mapping: a changed source file → its conventional test-file
 *  candidates (Python + JS conventions, tests/ and sibling layouts). */
export function relatedTestCandidates(changedPath: string): string[] {
  const norm = changedPath.replace(/\\/g, "/");
  const base = norm.split("/").pop() ?? norm;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  const dir = norm.includes("/") ? norm.slice(0, norm.lastIndexOf("/")) : "";
  const isPy = ext === ".py";
  const out: string[] = [];
  if (isPy) {
    for (const d of ["tests", "test", dir, "."]) {
      const p = d === "." ? `test_${stem}.py` : d === dir ? `${dir}/test_${stem}.py` : `${d}/test_${stem}.py`;
      if (!out.includes(p)) out.push(p);
    }
    out.push(`tests/${stem}_test.py`);
  } else {
    for (const d of [dir, "tests", "__tests__", dir ? `${dir}/__tests__` : "__tests__"]) {
      if (d === "" || d === ".") continue;
      for (const mid of [".test", ".spec"]) {
        out.push(`${d}/${stem}${mid}${ext}`);
      }
    }
    if (dir) out.push(`${dir}/__tests__/${stem}${ext}`);
  }
  return [...new Set(out)];
}

/** Existing candidates only (probe-backed). */
export function pickRelatedTests(changedPath: string, cwd: string, existsAbs: (abs: string) => boolean): string[] {
  return relatedTestCandidates(changedPath).filter((rel) => existsAbs(path.join(cwd, rel)));
}
