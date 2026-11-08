/* A5 — Python interpreter resolution: venv-first decision (pure), venv
 * activation-style env (PATH prepend + VIRTUAL_ENV, no command rewriting),
 * prompt formatting, and the real-machine detector shape. */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const {
  venvCandidates, choosePython, venvPathDir, detectPython, formatPythonInfo,
} = require("../dist/pythonenv.js");
const { buildBashEnv } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  const cwd = "C:\\proj";

  // (a) venv candidates — platform-correct segments, .venv preferred over venv
  const win = venvCandidates(cwd, "win32");
  assert(win.length === 2 && win[0].endsWith(".venv\\Scripts\\python.exe") && win[1].endsWith("venv\\Scripts\\python.exe"), "win32: .venv then venv under Scripts");
  const nix = venvCandidates("/p", "linux");
  // NOTE: path.join uses the HOST separator — the platform param picks the
  // RELATIVE SEGMENTS (bin vs Scripts, python vs python.exe), not the slashes
  assert(nix[0].endsWith("python") && nix[0].includes("bin") && !nix[0].includes("Scripts"), "posix: .venv under bin (host-separator aware)");
  assert(nix[1].endsWith("python") && nix[1].includes("bin") && !nix[1].includes("Scripts"), "posix: venv under bin (host-separator aware)");

  // (b) choosePython — preference order + null when absent
  const existsSet = new Set(win);
  assert(choosePython(cwd, (p) => existsSet.has(p), "win32") === win[0], "choosePython: .venv wins");
  assert(choosePython(cwd, (p) => p === win[1], "win32") === win[1], "choosePython: falls back to venv");
  assert(choosePython(cwd, () => false, "win32") === null, "choosePython: null when no venv");

  // (c) venv activation-style env — PATH prepend + VIRTUAL_ENV, no rewriting
  const venvPy = { exe: win[0], args: [], source: "venv", version: "3.11.4", venvDir: "C:\\proj\\.venv" };
  const env = buildBashEnv(cwd, { PATH: "C:\\Windows" }, venvPy);
  const firstPath = String(env.PATH).split(path.delimiter)[0];
  assert(firstPath === venvPathDir("C:\\proj\\.venv", "win32"), "buildBashEnv: venv Scripts dir FIRST on PATH");
  assert(env.VIRTUAL_ENV === "C:\\proj\\.venv", "buildBashEnv: VIRTUAL_ENV set");
  assert(String(env.PATH).includes("C:\\Windows"), "buildBashEnv: original PATH preserved after the venv dir");

  // (d) non-venv resolution leaves PATH alone
  const envSys = buildBashEnv(cwd, { PATH: "C:\\Windows" }, { exe: "python", args: [], source: "path", version: "3.12.1" });
  assert(envSys.PATH === "C:\\Windows" && !envSys.VIRTUAL_ENV, "buildBashEnv: system python → PATH untouched, no VIRTUAL_ENV");
  const envNone = buildBashEnv(cwd, { PATH: "C:\\Windows" }, null);
  assert(envNone.PATH === "C:\\Windows" && !envNone.VIRTUAL_ENV, "buildBashEnv: no python → PATH untouched");

  // (e) prompt formatting — all four branches
  assert(/NOT FOUND/.test(formatPythonInfo(null)), "format: null → NOT FOUND guidance");
  assert(/venv 3\.11\.4/.test(formatPythonInfo(venvPy)) && /resolve into/.test(formatPythonInfo(venvPy)), "format: venv branch mentions version + resolution");
  assert(/py -3/.test(formatPythonInfo({ exe: "py", args: ["-3"], source: "py-launcher", version: "3.11.8" })), "format: py-launcher branch says use py -3");
  assert(/system 3\.12\.1/.test(formatPythonInfo({ exe: "python", args: [], source: "path", version: "3.12.1" })), "format: system branch");

  // (f) real-machine detector: resolves a sensible result or null (shape check)
  const real = await detectPython(os.tmpdir());
  if (real === null) {
    console.log("      (no python on this machine — shape check skipped)");
  } else {
    assert(typeof real.exe === "string" && real.exe.length > 0, "detectPython: exe is a non-empty string (" + real.exe + ")");
    assert(Array.isArray(real.args), "detectPython: args array present");
    assert(real.version === "" || /^\d+\.\d+/.test(real.version), "detectPython: version shape (" + real.version + ")");
    assert(["venv", "path", "py-launcher"].includes(real.source), "detectPython: valid source (" + real.source + ")");
  }

  // (g) detectPython caches per cwd (same promise object returned)
  const again = await detectPython(os.tmpdir());
  assert(real === null ? again === null : again === real, "detectPython: cached per cwd");

  console.log(`\npyenv: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
