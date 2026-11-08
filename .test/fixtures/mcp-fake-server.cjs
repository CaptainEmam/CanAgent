/* Minimal fake MCP stdio server for mcp-client.test.cjs — answers the
 * handshake over newline-delimited JSON-RPC with scriptable failure modes:
 *   FAKE_ISERROR=1  → tools/call returns isError:true
 *   FAKE_HANG=1     → tools/call never replies (timeout test)
 *   FAKE_EXIT_FILE  → tools/call increments the file counter; the FIRST call
 *                     exits the process (crash + transparent respawn test) */
let buf = "";
const reply = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const fs = require("node:fs");

process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.method === "initialize") {
      reply({ jsonrpc: "2.0", id: m.id, result: { serverInfo: { name: "fake", version: "1.0.0" } } });
    } else if (m.method === "tools/list") {
      reply({
        jsonrpc: "2.0", id: m.id,
        result: {
          tools: [{
            name: "echo",
            description: "echo the text argument",
            inputSchema: { type: "object", properties: { text: { type: "string", description: "text to echo" } }, required: ["text"] },
          }],
        },
      });
    } else if (m.method === "tools/call") {
      const args = (m.params && m.params.arguments) || {};
      if (process.env.FAKE_ISERROR === "1") {
        reply({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "boom happened" }], isError: true } });
      } else if (process.env.FAKE_HANG === "1") {
        /* never reply */
      } else if (process.env.FAKE_EXIT_FILE) {
        let count = 0;
        try { count = parseInt(fs.readFileSync(process.env.FAKE_EXIT_FILE, "utf8"), 10) || 0; } catch { /* first */ }
        count++;
        fs.writeFileSync(process.env.FAKE_EXIT_FILE, String(count), "utf8");
        if (count === 1) process.exit(3); // crash on the FIRST call only
        reply({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "echo:" + (args.text ?? "") }] } });
      } else {
        reply({
          jsonrpc: "2.0", id: m.id,
          result: { content: [{ type: "text", text: "echo:" + (args.text ?? "") }, { type: "text", text: "line2" }] },
        });
      }
    }
  }
});
