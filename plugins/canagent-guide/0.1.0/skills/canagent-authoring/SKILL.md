---
name: canagent-authoring
description: Author skills and plugins for CanAgent — SKILL.md format, directory layouts, plugin manifest fields the loader reads, discovery order, size caps, and the AGENTS.md memory + learnings system.
---

# Authoring for CanAgent

## Skill anatomy

A skill is a folder containing a `SKILL.md` markdown file (plus an optional
`scripts/` subdirectory — the rendered skill header exposes the absolute skill dir
and scripts dir so bundled scripts resolve without guessing).

Optional frontmatter (only `name` and `description` are parsed):

```markdown
---
name: my-skill
description: One line (max 160 chars) saying when to use it.
---
```

- `name` defaults to the folder name when omitted. Quoted values and YAML
  folded/literal scalar description blocks are supported.
- For plain local skills the description falls back to the first heading/prose line.
- A `<!-- Trigger: … -->` HTML comment near the top of the body powers the mechanical
  task→skill matcher: its DISTINCTIVE words (stop-words and generic verbs excluded,
  plural-insensitive, morphological variants tried) are scored against the task text,
  and a skill auto-loads when it scores at least 2 word hits. Write triggers with
  specific nouns, not verbs like "build" or "create".
- Bodies are capped at `plugins.skillMaxChars` (default 12000 chars); longer bodies
  are served truncated with a notice pointing at the skill dir files.

## Where skills live and the discovery order

The registry scans IN ORDER and the first source holding a name wins — later
duplicates are silently dropped, so pick unique names:

1. **Plugin skills** — `plugins/<name>/<version>/<skillsDir>/<skill>/SKILL.md`,
   discovered via each loaded plugin's manifest.
2. **Workspace skills** — `.canagent/skills/<skill>/SKILL.md` in the ACTIVE project
   (per-project procedural knowledge travels with the project).
3. **Local engine skills** — `skills/<skill>/SKILL.md` in the agent's project root.

Only the discovery line (name — one-line description) sits in the system prompt; the
full body loads on demand through the `skill` tool, and the trigger matcher can
auto-inject the best match at turn start. The discovery line lists at most 60 skills.
Local + workspace skills and the `skill` tool always register, even with
`plugins.enabled: false`.

## Plugin manifest and layout

Store layout: `plugins/<name>/<version>/` — the version directory name must be dotted
numeric (`0.1.0`); if several exist the newest wins (dotted numeric comparison).

The manifest is read from the FIRST existing path:

1. `.canagent-plugin/plugin.json`
2. `.claude-plugin/plugin.json` (compatibility shim)
3. `manifest.json`

Fields the loader actually reads:

| Field | Meaning |
|---|---|
| `name` | Plugin name (must match the `plugins.allow` entry used to gate it). |
| `version` | Displayed version (the version DIRECTORY decides which one loads). |
| `description` | Shown in the loaded-plugin metadata. |
| `skills` | Directory containing skill packs (each subdir with a `SKILL.md`); default `"skills"` — resolved relative to the version dir. |
| `mcpServers` | Inline map of MCP stdio servers; falls back to a sibling `.mcp.json` shaped `{ "mcpServers": { … } }`. Only stdio in this phase — `type: "http"`/`url` servers are skipped; `enabled: false` disables a server. |

Template variables in server args/env/cwd are expanded:
`${ZCODE_PLUGIN_ROOT}` (version dir), `${ZCODE_PROJECT_DIR}` (workspace),
`${ZCODE_PLUGIN_DATA}` (writable per-plugin dir under `.canagent/plugin-data/<name>`),
`${ZCODE_PLUGIN_ID}`. Server cwd defaults to the workspace. Plugin tools register as
`mcp__<plugin>__<tool>` (bare-name aliases resolve only while unique). A plugin
offering neither a usable stdio server nor skills is skipped, not loaded as an empty
shell. Native `browser`/`computer` plugins are built in and gated by the same
allowlist.

## Enabling what you built

`canagent.config.json`:

```json
{ "plugins": { "enabled": true, "allow": ["my-plugin"] } }
```

- A PRESENT `allow` array is the absolute allowlist — even `[]` means nothing loads;
  an ABSENT `allow` array is **default-deny** at runtime (enable plugins explicitly in Settings).
- `plugins.allowSkills` lists local/workspace skill names opted in by the user (default-OFF when absent or empty); `plugins.workflowsEnabled: true` opts into the 11 dynamic-workflow tool schemas (default-OFF to save ~2,000 context tokens).
- `plugins.skillMaxChars` caps rendered skill bodies (default 12000); plugin tool
  outputs are capped at 50000 chars.

## AGENTS.md memory and learnings

`AGENTS.md` in the workspace root is the durable project memory — its content is
auto-injected into every future session's system prompt and survives compaction.
Keep it under ~100 lines, one bullet per durable fact (working commands, test-runner
quirks, conventions, ports); never store transient task state there. Update it via
the write/edit tools the moment something durable is learned; create it if missing.

The learnings engine appends a managed block marked
`<!-- canagent:learnings (auto-appended — durable error→fix knowledge) -->`:
after a turn completes successfully, any hint that FIRED is persisted there —
one line per hint (multi-line hints collapsed), hints shorter than 15 chars
dropped, longer ones cut at 220 chars, duplicates skipped (idempotent across
sessions), newest first, at most 25 lines, each suffixed `(learned <date>)`.
Treat the block as engine-managed knowledge: add your own durable facts as normal
bullets elsewhere in the file.
