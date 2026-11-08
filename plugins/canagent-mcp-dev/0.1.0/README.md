# canagent-mcp-dev

A developer-facing plugin that teaches the agent (and you) how plugins and MCP
servers are built for this host, using only facts verified in the host's own
source code.

## What it provides

- **Skill: `developing-plugins`** — the real plugin protocol, end to end:
  - how manifests are discovered (`plugins/<name>/<version>/` layout, the
    `.canagent-plugin/plugin.json` path and its fallbacks, highest-version pick);
  - the manifest fields the loader actually reads, and how `mcpServers`
    definitions (inline or sibling `.mcp.json`) are resolved into concrete
    spawn specs — host-bootstrap rewrites, template-variable expansion
    (`${ZCODE_PLUGIN_ROOT}`, `${ZCODE_PROJECT_DIR}`, `${ZCODE_PLUGIN_DATA}`,
    `${ZCODE_PLUGIN_ID}`), and the stdio-only pilot scope;
  - the exact wire contract a server must satisfy: newline-delimited JSON-RPC
    over stdio, the initialize → tools/list handshake, and how `tools/call`
    results and errors are surfaced;
  - tool registration rules (`mcp__<plugin>__<tool>` naming, description
    prefix and caps, output cap) and alias resolution behavior;
  - enable/disable semantics and the `plugins.allow` allow-list gate;
  - safety expectations for tool authors, with the first-party browser and
    desktop plugins as structural references;
  - one complete, original starter template: a zero-dependency Node stdio MCP
    server exposing a single `hello` tool, whose spawn spec is derived from
    the loader's real rewrite rules.

## Why zero dependencies

The host's own MCP client speaks plain newline-delimited JSON-RPC on a child
process's stdio — no SDK, no npm install. A server that does the same runs
anywhere Node runs, which is exactly what the loader's spawn rewrite assumes.

## Placement

This plugin ships skills only (no MCP servers of its own), so the loader picks
it up through its `skills/` directory and the skill registry lists
`developing-plugins` for on-demand loading.
