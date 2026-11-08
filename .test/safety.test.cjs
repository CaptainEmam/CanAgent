/* quick harness for the bash safety policy */
const { TOOLS } = require("../dist/tools/index.js");
const bash = TOOLS.find((t) => t.spec.name === "bash");

async function tryCmd(cmd) {
  try {
    await bash.run({ command: cmd }, { cwd: process.cwd(), approve: async () => true, status: () => {} });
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
