---
name: developing-plugins
description: Develop MCP servers and plugin tools for this host — manifest discovery, the stdio JSON-RPC handshake, tool naming and alias rules, the allow-list gate, safety expectations, and a zero-dependency starter server that runs on Node built-ins alone.
---

# Developing plugins for this host

A plugin is a versioned folder under `plugins/<name>/<version>/` whose
executable surface is MCP servers declared in a manifest. The host spawns those
servers over stdio, asks them for their tool list at startup, and registers
every tool into the normal tool registry — so plugin calls flow through the
same execution guards as built-in tools. Skills ship inside the same folder and
are picked up by the skill registry separately.

## 1. Discovery — where the manifest is found

The loader walks the plugins root, keeps only directories whose name does not
start with a dot, and inside each keeps version directories whose name matches
`digits(.digits)*` (`0.1.0`, `1.0`, `2`). The highest version wins (dotted
numeric compare, so `0.10.0` > `0.9.1`; non-numeric parts fall back to string
compare).

Inside the chosen version directory, the manifest is read from the first path
that exists and parses:

1. `.canagent-plugin/plugin.json` — canonical
2. `.zcode-plugin/plugin.json` — legacy fallback (accepted for compatibility)
3. `.claude-plugin/plugin.json` — fallback shim
4. `manifest.json` — last resort

A folder with no readable manifest is skipped with reason `no plugin.json
manifest`. Loading never throws: every per-plugin failure becomes a `skipped`
entry with a reason, so nothing vanishes silently.

## 2. Manifest fields the loader actually reads

- `description` — surfaced as the plugin description (string).
- `mcpServers` — map of server key → server definition (section 3).
- `skills` — optional string: directory (relative to the version dir) holding
  skill folders that each contain a `SKILL.md`. Default: `skills/`.
- `commands` — declared in the manifest interface but never consumed by the
  current loader. Do not rely on it; ship instructions as skills.
- `name`/`version` are informational: the loader takes the plugin name from
  the directory name and the version from the chosen version directory.

A plugin that offers nothing usable (no resolvable stdio server and no skill
folders) is recorded as skipped, never loaded as an empty shell.

## 3. Declaring servers

Server definitions live in `mcpServers` inside the manifest, or — when absent —
in a sibling `.mcp.json` at the version-directory root as
`{ "mcpServers": { ... } }`.

Per-definition fields the resolver reads: `command`, `args`, `cwd`, `env`,
`url`, `type`, `enabled`.

Resolution outcomes (each failure becomes a skip reason, not a crash):
- `type: "http"`, or a definition with `url` and no `command` → skipped:
  http servers are unsupported in this phase. stdio only.
- `enabled: false` → skipped: disabled in manifest.
- missing or empty `command` → skipped: no command.

## 4. How a definition becomes a spawn spec

Template variables are expanded in `args`, `env` values, `cwd` and `command`:

| Variable | Expands to |
|---|---|
| `${ZCODE_PLUGIN_ROOT}` | the plugin's version directory |
| `${ZCODE_PROJECT_DIR}` | the active workspace |
| `${ZCODE_PLUGIN_DATA}` | a writable per-plugin data dir (`<plugin-data-root>/<name>`; the default root is `<project>/.canagent/plugin-data`) |
| `${ZCODE_PLUGIN_ID}` | `<name>@local` — also injected into `env` automatically |

Two rewrites matter for authoring:
- If the joined args contain the host bootstrap marker (`__zcode-plugin-host`),
  the command becomes the runtime's own Node executable and args collapse to
  the single `.mjs`/`.cjs`/`.js` path found last in the original args.
- A bare `node` command (ending in `node` or `node.exe`) is replaced by the
  runtime's own Node executable.

`env` entry `ELECTRON_RUN_AS_NODE` is always stripped. `cwd` defaults to
`${ZCODE_PROJECT_DIR}`.

Practical consequence: the portable spawn spec is
`{ "command": "node", "args": ["${ZCODE_PLUGIN_ROOT}/server.mjs"] }` — it runs
on the runtime's Node with a path relative to your plugin folder, no hardcoding.

## 5. The wire protocol your server must speak

Newline-delimited JSON-RPC 2.0 on stdio (one JSON object per line on stdout).
Lifecycle: the client spawns lazily on first use, keeps the process alive
across turns, transparently respawns after a crash, and kills it at process
exit. Handshake: `initialize` (protocolVersion `2024-11-05`) →
`notifications/initialized` → `tools/list`, with a 20 s startup budget;
`tools/call` gets a 120 s budget by default.

Rules your server must follow:
- Answer only requests carrying a numeric `id`; notifications get no answer.
- `initialize` → result with `protocolVersion`, `capabilities`, `serverInfo`.
- `tools/list` → `{ "tools": [ { "name", "description", "inputSchema" } ] }`.
  Each tool's `inputSchema` is forwarded verbatim as its JSON Schema on the
  agent wire — write a real schema, not `{}`.
- `tools/call` → `{ "content": [ { "type": "text", "text": "..." } ] }`. Text
  parts are joined; if there is no text, a `structuredContent` value is
  stringified. Return `isError: true` with a text explanation for real
  failures — the host surfaces that as an error honestly, never fakes success.
- Logs go to stderr only (the last few KB of stderr are attached to error
  messages for diagnosis). Non-JSON bytes on stdout are protocol pollution and
  are reported as diagnostics — never log to stdout.

## 6. Tool registration, naming and aliases

Every discovered tool is registered as `mcp__<pluginName>__<toolName>`. Its
description gets a `[plugin <name>]` prefix and is capped at 900 characters.

Model-invented shorthand is mapped back to the full name (`resolveAlias`): a
leading `functions.` prefix is stripped; an exact full-name match wins; then a
suffix map lets `<plugin>__<tool>` and the bare `<tool>` resolve — but only
while each is unambiguous. A bare tool name shared by two different plugins is
marked ambiguous and becomes unusable. Name your tools distinctly.

## 7. Enable/disable and the allow gate

Plugins load only when `plugins.enabled` is true in config. The
`plugins.allow` array follows exact semantics: a PRESENT array is the absolute
truth (an empty array means nothing loads — the settings panel's all-unchecked
state); an ABSENT array means every discovered plugin loads. The same gate
applies to the built-in browser and desktop plugins. A blocked plugin is
skipped with reason `not in plugins.allow`; changing the list triggers a live
reload.

## 8. Safety expectations for tool authors

- Treat every tool argument as untrusted input: validate types and ranges
  before acting, and never echo or execute raw argument text as code or shell.
- Plugin tools register into the normal registry and dispatch through the same
  execution guards as built-ins. This pilot's plugin surface is read-only;
  mutating actions belong behind a permission declaration, like the built-ins
  do (their mutating tools carry a permission need that gates the call).
- One tool's output pushed into context is capped at 50,000 characters (with
  an explicit truncation marker) — keep outputs compact anyway.
- Skills are knowledge, not bypasses: every guard and permission still applies
  on top of anything a skill or plugin teaches.

## 9. Structural references: the first-party browser and desktop plugins

The built-in `browser` (8 tools) and `computer` (6 tools) plugins are
implemented directly in the engine and registered under the same allow gate.
Copy their structure: tight tool specs with self-describing parameters;
honest errors (`needs {"url":…}` instead of guessing); observation channels
ungated, mutating actions gated; platform guards that fail honestly; state
(session, refs) kept only for the last observation with stale-use hints.
Their full source is the best model of how a well-behaved tool family looks.

## 10. Starter template — zero-dependency stdio MCP server

Layout:

```
plugins/hello-plugin/0.1.0/
  .canagent-plugin/plugin.json
  server.mjs
```

`.canagent-plugin/plugin.json`:

```json
{
  "name": "hello-plugin",
  "version": "0.1.0",
  "description": "A one-tool starter plugin.",
  "mcpServers": {
    "hello": { "command": "node", "args": ["${ZCODE_PLUGIN_ROOT}/server.mjs"] }
  }
}
```

The loader rewrites bare `node` to the runtime's Node, expands
`${ZCODE_PLUGIN_ROOT}` to the version directory, injects
`ZCODE_PLUGIN_ID=hello-plugin@local` into the environment, and defaults `cwd`
to the workspace.

`server.mjs` (Node built-ins only):

```js
import { createInterface } from "node:readline";

const TOOLS = [{
  name: "hello",
  description: "Return a greeting for the given name.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string", description: "Who to greet" } },
    required: []
  }
}];

function result(id, r) {
  return JSON.stringify({ jsonrpc: "2.0", id, result: r }) + "\n";
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try { msg = JSON.parse(t); } catch { return; }
  if (typeof msg.id !== "number" || !msg.method) return; // notification
  const { method, params } = msg;
  if (method === "initialize") {
    process.stdout.write(result(msg.id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "hello-server", version: "0.1.0" }
    }));
  } else if (method === "tools/list") {
    process.stdout.write(result(msg.id, { tools: TOOLS }));
  } else if (method === "tools/call") {
    const who = String(params?.arguments?.name ?? "").trim() || "world";
    if (who.length > 200) {
      process.stdout.write(result(msg.id, {
        content: [{ type: "text", text: "name must be at most 200 characters" }],
        isError: true
      }));
    } else {
      process.stdout.write(result(msg.id, {
        content: [{ type: "text", text: `hello, ${who}!` }]
      }));
    }
  } else {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: msg.id,
      error: { code: -32601, message: `unknown method: ${method}` }
    }) + "\n");
  }
});
```

Logs, if any, go to `process.stderr` — never stdout.

## 11. Verification checklist

1. Folder is `plugins/<name>/<version>/` with a version-matching directory name.
2. Manifest at `.canagent-plugin/plugin.json` parses; `mcpServers` entries all
   carry a stdio `command`.
3. `node dist/…`-style args use `${ZCODE_PLUGIN_ROOT}`; no `url`-only defs.
4. Server answers `initialize`, `tools/list`, `tools/call` over stdio lines;
   logs on stderr only.
5. Tool names unique across plugins (bare-name aliasing stays unambiguous).
6. Skill folders under `skills/` each contain a `SKILL.md`.
