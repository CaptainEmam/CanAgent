/* A2 — System environment probe: pure formatter branches + real-machine
 * probe shape. The Agent integration (prompt injection) is covered by the
 * behavioral suite (agentsmd/wmap assert prompt sections the same way). */
const os = require("node:os");
const { probeSystemEnv, formatSysEnv } = require("../dist/sysprobe.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const fake = (over = {}) => ({
  osLine: "win32 10.0.26300 x64",
  nodeVersion: "v22.17.0",
  gitVersion: "2.45.1.windows.1",
  python: { exe: "python", args: [], source: "path", version: "3.12.8" },
  pipLine: "pip 24.2",
  shellLine: "cmd.exe",
  cwd: "C:\\proj",
  ...over,
});

(async () => {
  // (a) formatter — happy path: all facts present, compact, English
  const s = formatSysEnv(fake());
  assert(s.includes("# SYSTEM ENVIRONMENT"), "format: section header present");
  assert(s.includes("win32 10.0.26300 x64") && s.includes("cmd.exe"), "format: OS + shell line");
  assert(s.includes("v22.17.0") && s.includes("2.45.1.windows.1"), "format: node + git line");
  assert(s.includes("system 3.12.8") && s.includes("pip 24.2"), "format: python + pip line");
  assert(s.includes("C:\\proj"), "format: workspace line");
  assert(s.split("\n").length <= 7, "format: compact (≤7 lines)");

  // (b) formatter — missing git/pip degrade gracefully
  const s2 = formatSysEnv(fake({ gitVersion: null, pipLine: null }));
  assert(/git: NOT FOUND/.test(s2) && !s2.includes("pip "), "format: git absent → NOT FOUND, pip omitted");

  // (c) formatter — python absent branch surfaces the NOT FOUND guidance
  const s3 = formatSysEnv(fake({ python: null, pipLine: null }));
  assert(/python: NOT FOUND/.test(s3) && /py -3/.test(s3), "format: python absent → guidance present");

  // (d) formatter — venv python branch
  const s4 = formatSysEnv(fake({ python: { exe: "C:\\proj\\.venv\\Scripts\\python.exe", args: [], source: "venv", version: "3.11.4", venvDir: "C:\\proj\\.venv" } }));
  assert(/venv 3\.11\.4/.test(s4), "format: venv python named as venv");

  // (e) real probe on this machine — shape + cache
  const e = await probeSystemEnv(os.tmpdir());
  assert(typeof e.osLine === "string" && e.osLine.includes(os.platform()), "probe: osLine carries the platform (" + e.osLine + ")");
  assert(/^v\d+\./.test(e.nodeVersion), "probe: node version shape (" + e.nodeVersion + ")");
  assert(typeof e.shellLine === "string" && e.shellLine.length > 0, "probe: shell line present (" + e.shellLine + ")");
  assert(e.python === null || typeof e.python.exe === "string", "probe: python best-effort");
  assert(e.gitVersion === null || /^\d+\.\d+/.test(e.gitVersion), "probe: git version shape (" + (e.gitVersion ?? "absent") + ")");
  const e2 = await probeSystemEnv(os.tmpdir());
  assert(e === e2, "probe: cached per cwd (same promise object)");

  console.log(`\nsysprobe: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
