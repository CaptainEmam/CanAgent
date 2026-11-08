/* PLUGIN SYSTEM — MCP stdio client against the FAKE server fixture:
 * handshake, tools/list caching, multi-part call results, MCP isError →
 * ToolError, request timeout, crash → pending rejection → transparent
 * respawn on the next call. */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { McpStdioClient } = require("../dist/plugins/mcp.js");
const { ToolError } = require("../dist/types.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const FIXTURE = path.join(__dirname, "fixtures", "mcp-fake-server.cjs");

(async () => {
  // (a) startup + tools/list with the real JSON Schema riding through
  const c = new McpStdioClient("fake", process.execPath, [FIXTURE]);
  const tools = await c.listTools();
  assert(tools.length === 1 && tools[0].name === "echo", "client: tools/list returns the echo tool");
  assert(tools[0].inputSchema.properties.text.type === "string", "client: inputSchema passes through intact");

  // (b) tools/call: multi-part text content joined with newlines
  const out = await c.callTool("echo", { text: "hello" });
  assert(out === "echo:hello\nline2", `client: multi-part content joined (got ${JSON.stringify(out)})`);

  // (c) MCP isError → honest ToolError with the server's text
  const cErr = new McpStdioClient("fake-err", process.execPath, [FIXTURE], { env: { FAKE_ISERROR: "1" } });
  let threw = "";
  try { await cErr.callTool("echo", { text: "x" }); } catch (e) { threw = String(e.message ?? e); }
  assert(threw.includes("boom happened"), `client: isError surfaces the server text (got ${threw.slice(0, 80)})`);
  await cErr.shutdown();

  // (d) request timeout
  const cHang = new McpStdioClient("fake-hang", process.execPath, [FIXTURE], { env: { FAKE_HANG: "1" }, callTimeoutMs: 400 });
  threw = "";
  try { await cHang.callTool("echo", { text: "x" }); } catch (e) { threw = String(e.message ?? e); }
  assert(threw.includes("timed out"), `client: hanging call times out (got ${threw.slice(0, 80)})`);
  await cHang.shutdown();

  // (e) crash mid-call: pending rejected with the honest cause, next call
  // transparently respawns and succeeds
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-mcp-"));
  const counter = path.join(dir, "calls");
  const cCrash = new McpStdioClient("fake-crash", process.execPath, [FIXTURE], { env: { FAKE_EXIT_FILE: counter }, callTimeoutMs: 8000 });
  threw = "";
  try { await cCrash.callTool("echo", { text: "first" }); } catch (e) { threw = String(e.message ?? e); }
  assert(threw.includes("exited"), `client: crash rejects the in-flight call (got ${threw.slice(0, 100)})`);
  const second = await cCrash.callTool("echo", { text: "second" });
  assert(second === "echo:second", `client: next call respawns transparently (got ${JSON.stringify(second)})`);
  await cCrash.shutdown();

  // (f) shutdown kills the child (nothing lingers)
  await c.shutdown();
  assert(!c.alive, "client: shutdown → not alive");

  console.log(`\nmcp-client.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
