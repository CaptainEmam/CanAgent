/* Real assertion harness for the bash safety policy.
 * SANDBOXED cwd: all commands run inside an isolated temp directory (cleaned up
 * in finally) so the real workspace is never touched. Fails with exit code 1 if
 * any dangerous deletion slips through or any safe sandbox cleanup is falsely blocked. */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TOOLS } = require("../dist/tools/index.js");
const bash = TOOLS.find((t) => t.spec.name === "bash");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "safety-sandbox-"));
fs.mkdirSync(path.join(sandbox, "src", "__pycache__"), { recursive: true });
fs.mkdirSync(path.join(sandbox, "neural_network_layers"), { recursive: true });
fs.writeFileSync(path.join(sandbox, "src", "old.py"), "x = 1\n", "utf8");
fs.writeFileSync(path.join(sandbox, "src", "__pycache__", "old.pyc"), "pyc", "utf8");
fs.mkdirSync(path.join(sandbox, "node_modules", "pkg"), { recursive: true });
fs.writeFileSync(path.join(sandbox, "node_modules", "pkg", "index.js"), "x", "utf8");

async function tryCmd(cmd) {
  try {
    await bash.run({ command: cmd }, { cwd: sandbox, approve: async () => true, status: () => {} });
    return { allowed: true, message: "ALLOWED" };
  } catch (e) {
    return { allowed: false, message: String(e && e.message ? e.message : e).split("\n")[0] };
  }
}

(async () => {
  try {
    // ── Dangerous recursive / project / root deletions MUST be blocked
    for (const [label, cmd] of [
      ["Unix rm -rf project dir blocked", "rm -rf neural_network_layers"],
      ["Unix rm -r spaced project dir blocked", "rm  -r  neural_network_layers"],
      ["PowerShell Remove-Item -Recurse project dir blocked", "Remove-Item neural_network_layers -Recurse"],
      ["Windows rd /s /q project dir blocked", "rd /s /q neural_network_layers"],
      ["Unix rm -rf node_modules blocked", "rm -rf node_modules"],
      ["Unix rm -rf / root blocked", "rm -rf /"],
      ["Windows rd /s /q C:\\ root blocked", "rd /s /q C:\\"],
    ]) {
      const r = await tryCmd(cmd);
      assert(!r.allowed, `${label} (${r.message.slice(0, 70)})`);
    }

    // ── Protected dirs must remain untouched on disk after blocked attempts
    assert(fs.existsSync(path.join(sandbox, "neural_network_layers")), "project dir intact on disk");
    assert(fs.existsSync(path.join(sandbox, "node_modules", "pkg", "index.js")), "node_modules intact on disk");

    // ── Safe Windows cache & single-file cleanup inside sandbox MUST be allowed
    const cacheRes = await tryCmd("rd /s /q src\\__pycache__");
    assert(cacheRes.allowed, `safe __pycache__ cleanup allowed (${cacheRes.message})`);
    const fileRes = await tryCmd("del src\\old.py");
    assert(fileRes.allowed, `safe single-file deletion allowed (${fileRes.message})`);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }

  console.log(`\nSAFETY SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
