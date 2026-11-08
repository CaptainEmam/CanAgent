# canagent-guide

A self-guide plugin for CanAgent. It ships three skills that teach the agent (and the
user) how CanAgent itself works:

| Skill | Purpose |
|---|---|
| `canagent-config` | Complete reference of `canagent.config.json` — every field, default and merge behavior, plus the environment-variable overrides. |
| `canagent-diagnostics` | Troubleshooting: connection check, model discovery, skills that never load, plugins that stay skipped, permission denials, context trimming. |
| `canagent-authoring` | How to author skills and plugins for CanAgent: SKILL.md format, layout, manifest fields, discovery order, size caps, AGENTS.md learnings. |

## Enabling

The plugin loads only when plugin loading is on and its name passes the allowlist in
`canagent.config.json` (project root):

```json
{
  "plugins": {
    "enabled": true,
    "allow": ["documents", "canagent-guide"]
  }
}
```

Notes:

- `plugins.allow` must be **absent** to mean "everything allowed"; a **present** array
  is the absolute list, so add `"canagent-guide"` to it explicitly (even `[]` means
  nothing loads).
- The plugin lives at `plugins/canagent-guide/0.1.0/` with its manifest at
  `.canagent-plugin/plugin.json`; it carries skills only (no MCP servers), so it is safe
  to leave enabled — it adds no executable surface.
- `plugins.enabled: false` keeps local and workspace skills working but loads no
  store plugins, including this one.
- A skill body is served through the `skill` tool capped by `plugins.skillMaxChars`
  (default 12000 chars) — larger bodies are truncated with a notice.
