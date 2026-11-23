---
name: canagent-diagnostics
description: Diagnose CanAgent problems — connection checks, model discovery, skills that never load, plugins that stay skipped, permission denials, and context trimming behavior.
---

# Diagnosing CanAgent

## 1. Connection check

Run `canagent.cmd check` (or `npm run setup`): it pings the configured server and
prints the available model list.

- `✓ reachable` + model list → connection is fine.
- `✗ cannot reach` → the server is not running, or `baseURL` is wrong. Check that the
  model server itself is up, that `baseURL` ends in `/v1`, and that the port matches.
- A 404 on `/models` is NOT fatal — some servers do not implement that endpoint; try
  launching the agent directly.
- Empty replies usually mean a bad `model` name — it must match an entry the server
  actually exposes (verify against the model list).
- Timeouts on slow local servers → raise `requestTimeoutMs`.
- `baseURL` trailing slashes are stripped automatically, so `http://host:port/v1/`
  and `/v1` behave identically.

Environment overrides can mask file edits: `AGENT_BASE_URL`, `AGENT_API_KEY` and
`AGENT_MODEL` replace the config values whenever set — clear them if your
`canagent.config.json` edits seem ignored. A JSON typo is reported loudly
(`[config] FAILED to parse ...`) and the agent then runs on pure defaults
(localhost:1234, qwen2.5-coder:7b) — a classic cause of "cannot reach" right after
editing the config.

## 2. Model list refresh and live switching

- `canagent.cmd check` fetches the server's model list on demand.
- In the TUI, `/models` shows the current server's models; `/model <id>` swaps the
  model and `/url <endpoint>` swaps the endpoint immediately without restarting.
- Small chat templates may not honor tool calls — prefer coder models (7B and up).

## 3. Skill not discovered

The unified registry scans three sources IN ORDER and the first source holding a name
wins (later duplicates are dropped):

1. **Plugin skills** — `plugins/<name>/<version>/<skillsDir>/<skill>/SKILL.md`
   (`skillsDir` = the manifest's `skills` field, default `skills`).
2. **Workspace skills** — `.canagent/skills/<skill>/SKILL.md` inside the active project.
3. **Local engine skills** — `skills/<skill>/SKILL.md` in the project root.

Checklist when a skill is missing:

- The folder must contain a file literally named `SKILL.md`.
- Name resolution: frontmatter `name:` wins, else the folder name. Lookup is
  case-insensitive by skill name OR folder basename.
- Description: frontmatter `description:`; for plain local skills it falls back to the
  first heading/prose line (HTML comment lines such as `<!-- Trigger: … -->` are
  skipped), capped at 160 chars.
- The system-prompt discovery line lists at most 60 skills; beyond that it shows a
  "…N more" tail.
- `plugins.enabled: false` disables ONLY store-plugin skills — local and workspace
  skills plus the `skill` tool still register.
- A skill body over `plugins.skillMaxChars` (default 12000 chars) is served truncated
  with an explicit notice — it still loads.

## 4. Plugin disabled or not loaded

The store layout is `plugins/<name>/<version>/`; only directories whose name is a
dotted numeric version are considered, and the NEWEST version wins. A plugin is
recorded as skipped (with a reason) when:

- **No version directories** — the folder has no `0.1.0`-style subdirectory.
- **No manifest** — none of `.canagent-plugin/plugin.json`, `.claude-plugin/plugin.json`,
  `manifest.json` exists in the version dir.
- **`not in plugins.allow`** — a PRESENT `plugins.allow` array is the absolute
  allowlist (even `[]` = nothing loads); an ABSENT array is **default-deny** at runtime. The
  native `browser` and `computer` plugins pass through the same gate.
- **`plugins.enabled` is not `true`** — no store plugins are attempted at all.
- **No stdio servers or skills usable** — a pure-http plugin (or one with nothing
  this runtime can execute) is skipped instead of loading as an empty shell.
- Per-server skips: `http` MCP servers are unsupported in this phase; `enabled: false`
  in the manifest disables a server; a server with no `command` is rejected.

Success looks like the status line: `plugins: N loaded (T tools) · S skills · K
skipped` — a non-zero K points at the specific skip reasons above.

## 5. Permission denials

Each of `bash`, `write`, `edit`, `browser`, `computer`, `workflow` is `"ask"`,
`"allow"`, or `"deny"`. `ask` shows an approval card in the terminal — `y` approves,
anything else rejects. `/perm <tool> <allow|ask|deny>` changes a permission live.
File tools are confined to the project root — any outside path is rejected with a
message — and catastrophic commands are blocked in code regardless of permissions.

## 6. Context trimming

- `contextTokens` (`0`/null = Auto, probed from local server `n_ctx`) and `contextCharLimit` (legacy fallback) bound the conversation; history is trimmed automatically when exceeded.
- The AGENTS.md project memory and the task state survive compaction — they are
  re-injected rather than lost.
- Plugin tool outputs are capped at 50000 chars (truncated with a notice); skill
  bodies at `plugins.skillMaxChars` (default 12000).
