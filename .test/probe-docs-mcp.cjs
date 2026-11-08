/* Feasibility probe for the plugins pilot: spawn the REAL documents MCP
 * server (plugins/documents/0.2.1/dist/server.mjs) over stdio, run
 * initialize → initialized → tools/list → tools/call, print what comes back.
 * Zero dependencies. Run with the bundled node:
 *   .tools/node-v22.17.0-win-x64/node.exe .test/probe-docs-mcp.cjs
 */
const { spawn } = require("node:child_process");
const path = require("node:path");

const SERVER = path.join(__dirname, "..", "plugins", "documents", "0.2.1", "dist", "server.mjs");
const CWD = path.join(__dirname, "..");

const child = spawn(process.execPath, [SERVER], {
  cwd: CWD,
  env: { ...process.env, ZCODE_WORKSPACE_ROOT: CWD, ZCODE_PLUGIN_ID: "documents@local" },
  stdio: ["pipe", "pipe", "pipe"],
});

let buf = "";
let step = 0;
child.stdout.on("data", (d) => {
  buf += d.toString("utf8");
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.log("NON-JSON:", line.slice(0, 200)); continue; }
    if (msg.id === 1) {
      step = 1;
      console.log("INITIALIZE OK:", JSON.stringify(msg.result?.serverInfo ?? msg.result?.protocolVersion ?? {}));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    } else if (msg.id === 2) {
      step = 2;
      const tools = msg.result?.tools ?? [];
      console.log("TOOLS/LIST:", tools.length, "tools");
      for (const t of tools)
        console.log("  -", t.name, "| props:", Object.keys(t.inputSchema?.properties ?? {}).join(","));
      // first real tools/call against the plugin binary
      const first = tools.find((t) => /list|get/i.test(t.name)) ?? tools[0];
      if (!first) { child.kill(); process.exit(1); }
      console.log("TOOLS/CALL →", first.name);
      child.stdin.write(JSON.stringify({
        jsonrpc: "2.0", id: 3, method: "tools/call",
        params: { name: first.name, arguments: {} },
      }) + "\n");
    } else if (msg.id === 3) {
      step = 3;
      console.log("TOOLS/CALL RESULT:", JSON.stringify(msg.result ?? msg.error ?? {}).slice(0, 900));
      child.kill();
      process.exit(0);
    }
  }
});
child.stderr.on("data", (d) => process.stderr.write("[server-stderr] " + d.toString()));
child.on("error", (e) => { console.log("SPAWN ERROR:", e.message); process.exit(1); });
child.on("exit", (c) => { if (step < 3) { console.log("server exited early, code", c); process.exit(1); } });

child.stdin.write(JSON.stringify({
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: {
    protocolVersion: "2024-11-05", capabilities: {},
    clientInfo: { name: "canagent-probe", version: "0.1.0" },
  },
}) + "\n");

setTimeout(() => { console.log("TIMEOUT — no round trip in 25s (step " + step + ")"); child.kill(); process.exit(2); }, 25000);
