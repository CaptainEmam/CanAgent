/* First-party MCP stdio TEST SERVER (CanAgent fixture) — newline-delimited
 * JSON-RPC 2.0: initialize → tools/list → tools/call. Zero dependencies.
 * Tools: write_note / get_view (stateful) / read_note — the workspace
 * boundary is enforced with an honest MCP isError, mirroring the engine's
 * real plugin contract. */
import * as fs from "node:fs";
import * as path from "node:path";

const WS = process.env.ZCODE_WORKSPACE_ROOT || process.cwd();
let note = null; // { path, text }

const tools = [
  {
    name: "write_note",
    description: "Save a text note inside the workspace",
    inputSchema: { type: "object", properties: { path: { type: "string" }, text: { type: "string" } }, required: ["path", "text"] },
  },
  {
    name: "get_view",
    description: "Show the currently open note",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "read_note",
    description: "Read a note file from the workspace",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
];

const resolveIn = (p) => path.resolve(WS, String(p));
const insideWS = (p) => {
  const r = resolveIn(p);
  return r === path.resolve(WS) || r.startsWith(path.resolve(WS) + path.sep);
};

async function handle(msg) {
  const { method, params } = msg;
  if (method === "initialize") {
    return {
      protocolVersion: params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture-host", version: "0.2.0" },
    };
  }
  if (method === "tools/list") return { tools };
  if (method === "tools/call") {
    const { name, arguments: a = {} } = params ?? {};
    if (name === "write_note") {
      if (!insideWS(a.path)) {
        return { isError: true, content: [{ type: "text", text: `write_note refused: "${a.path}" is outside this workspace (${WS})` }] };
      }
      note = { path: String(a.path), text: String(a.text ?? "") };
      return { content: [{ type: "text", text: `note saved: ${note.path}` }] };
    }
    if (name === "get_view") {
      if (!note) return { content: [{ type: "text", text: "no note open" }] };
      return { content: [{ type: "text", text: JSON.stringify(note, null, 1) }] };
    }
    if (name === "read_note") {
      if (!insideWS(a.path)) {
        return { isError: true, content: [{ type: "text", text: `read_note refused: outside this workspace` }] };
      }
      try {
        const t = fs.readFileSync(resolveIn(a.path), "utf8");
        return { content: [{ type: "text", text: t.slice(0, 4000) }] };
      } catch {
        return { isError: true, content: [{ type: "text", text: `file not found: ${a.path}` }] };
      }
    }
    return { isError: true, content: [{ type: "text", text: `unknown tool: ${name}` }] };
  }
  return {};
}

let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  pending += chunk;
  let idx;
  while ((idx = pending.indexOf("\n")) !== -1) {
    const line = pending.slice(0, idx).trim();
    pending = pending.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === undefined) continue; // notification — no reply
    handle(msg)
      .then((result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n"))
      .catch((e) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String((e && e.message) || e) } }) + "\n"));
  }
});
process.stdin.on("end", () => process.exit(0));
