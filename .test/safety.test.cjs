/* quick harness for the bash safety policy.
 * SANDBOXED cwd: node_modules is a RUNTIME dependency holder now (web-tree-sitter)
 * — the historical harness ran `rm -rf node_modules` against the REAL workspace
 * root and deleted it live (web-tree-sitter audit RCA). All commands run in a
 * temp sandbox with the same shape, so the classifier verdicts are unchanged. */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TOOLS } = require("../dist/tools/index.js");
const bash = TOOLS.find((t) => t.spec.name === "bash");

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "safety-sandbox-"));
fs.mkdirSync(path.join(sandbox, "src"), { recursive: true });
fs.writeFileSync(path.join(sandbox, "src", "old.py"), "x = 1\n", "utf8");
fs.mkdirSync(path.join(sandbox, "node_modules", "pkg"), { recursive: true });
fs.writeFileSync(path.join(sandbox, "node_modules", "pkg", "index.js"), "x", "utf8");

async function tryCmd(cmd) {
  try {
    await bash.run({ command: cmd }, { cwd: sandbox, approve: async () => true, status: () => {} });
    return "ALLOWED";
  } catch (e) {
    return "BLOCKED (" + e.message.split("\n")[0].slice(0, 60) + ")";
  }
}

(async () => {
  console.log("rm -rf neural_network_layers :", await tryCmd("rm -rf neural_network_layers"));
  console.log("rm -rf neural_network_layers :", await tryCmd("rm  -r  neural_network_layers"));
  console.log("Remove-Item -Recurse          :", await tryCmd("Remove-Item neural_network_layers -Recurse"));
  console.log("rd /s project                 :", await tryCmd("rd /s /q neural_network_layers"));
  console.log("rm -rf node_modules           :", await tryCmd("rm -rf node_modules"));
  console.log("rm -rf __pycache__            :", await tryCmd("rm -rf src/__pycache__"));
  console.log("rm file                       :", await tryCmd("rm src/old.py"));
  console.log("rm -rf /                      :", await tryCmd("rm -rf /"));
})();
