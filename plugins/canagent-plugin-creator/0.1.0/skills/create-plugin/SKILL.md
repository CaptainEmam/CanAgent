---
name: create-plugin
description: Build a new CanAgent plugin end to end — scaffold the marketplace layout, write a manifest the loader really reads, add a skill, enable it in plugins.allow, and prove discovery with the engine's own loader.
---

<!-- Trigger: create a new plugin, scaffold a plugin, plugin.json manifest, plugins.allow, plugin not discovered, write a SKILL.md for a plugin, package a CanAgent plugin. -->

# Creating a CanAgent plugin

This is the DO-IT recipe. Everything below was verified against
`src/plugins/loader.ts`, `src/plugins/skills.ts` and `src/config.ts` — do not
invent manifest fields beyond what is listed here.

## 0. Decide the shape

A plugin is a versioned folder under `plugins/` in the CanAgent project root.
Its executable surface can be (a) skills only — markdown instruction packs,
(b) stdio MCP servers, or (c) both. Start with **skills only** unless the
plugin genuinely needs to spawn a process; skills-only plugins need no child
process and are the smallest correct artifact.

## 1. Scaffold the layout

```
plugins/<name>/
  0.1.0/                        ← version dir, dotted digits ONLY
    .canagent-plugin/plugin.json   ← manifest
    README.md
    skills/<skill-name>/
      SKILL.md
    .mcp.json                   ← optional, see step 3
```

Two layout facts the loader enforces (verified in `loadPlugins`):

- The plugin **name is the folder name** and the **version is the version
  folder name** — the loader picks the newest directory matching
  `/^\d+(\.\d+)*$/`. A folder like `v1` or `draft` makes the whole plugin
  skip with "no version directories".
- The manifest is read from `.canagent-plugin/plugin.json`; the fallbacks are
  `.zcode-plugin/plugin.json` (legacy, accepted for compatibility),
  `.claude-plugin/plugin.json`, then `manifest.json`.

## 2. Write the manifest

Fields the loader actually consumes:

| Field | Meaning |
|---|---|
| `description` | Shown in status lines and discovery output |
| `skills` | Optional string: path to the skills dir, **default `"skills"`** — omit it for the standard layout |
| `mcpServers` | Map of stdio server defs (or use a sibling `.mcp.json` with a top-level `mcpServers` key) |

Server def fields: `command`, `args`, `cwd` (defaults to the workspace), `env`,
`enabled:false` to disable one, `timeoutMs`. Template variables expanded in
args/env/cwd: `${ZCODE_PLUGIN_ROOT}` (the version dir), `${ZCODE_PROJECT_DIR}`,
`${ZCODE_PLUGIN_DATA}`, `${ZCODE_PLUGIN_ID}`. HTTP servers are not supported
in this phase and will be skipped.

`name`, `version`, `author`, `license`, `keywords` are fine to include as
metadata, but identity comes from the directories, not from the JSON.

Minimal manifest:

```json
{
  "name": "greeter",
  "version": "0.1.0",
  "description": "Adds a greeting convention skill",
  "skills": "skills"
}
```

## 3. Write the skill

`skills/<skill-name>/SKILL.md` is discovered when the file exists inside a
direct subfolder of the skills dir. Frontmatter is parsed by `src/plugins/skills.ts`
and understands exactly two keys: `name` and `description` (plain, quoted, or
a YAML folded block `>-`). Missing `name` falls back to the folder name. Put
an HTML trigger comment in the body — see the skill-creation recipe for how
the matcher scores it.

## 4. Enable it

Config lives in `canagent.config.json` at the project root. Gate semantics:

- `plugins.enabled` must be `true` (it is by default).
- If `plugins.allow` is a **present array, it is the absolute list** — even
  `[]` loads nothing. ADD your plugin to the existing array; do not replace it:

  ```json
  { "plugins": { "allow": ["documents", "greeter"] } }
  ```

- If `plugins.allow` is absent, every discovered plugin loads.

A config change takes effect on the next engine session/reload, not mid-session.

## 5. MANDATORY verification — run OUR loader

Before calling the task done, prove the plugin is discovered by the engine's
own compiled loader (`loadPlugins` is the exported function — verified in
`dist/plugins/loader.js`). From the CanAgent project root:

```
node -e "const {loadPlugins}=require('./dist/plugins/loader.js');const r=loadPlugins('plugins',{allow:['greeter'],workspace:process.cwd()});console.log(JSON.stringify(r,null,2))"
```

Expected: `plugins` contains an entry `name:"greeter"`, `version:"0.1.0"`,
and `skillDirs` with one path ending in `skills/greeter`. `skipped` must not
mention your plugin.

Also prove the SKILL.md registers:

```
node -e "const {loadPlugins}=require('./dist/plugins/loader.js');const {discoverSkills}=require('./dist/plugins/skills.js');const r=loadPlugins('plugins',{workspace:process.cwd()});console.log(discoverSkills('skills',r.plugins).filter(s=>s.source==='greeter'))"
```

The entry should carry your frontmatter description (capped at 160 chars).

## 6. Honest failure triage

Every loader failure is a `skipped` entry with a `reason` string. Map:

| Skip reason | Real cause |
|---|---|
| `no version directories` | Version folder missing or not dotted-numeric (`v1`, `0_1` fail) |
| `no plugin.json manifest` | No `.canagent-plugin/plugin.json` (and no fallback) — check spelling and that it is inside the VERSION dir |
| `not in plugins.allow` | Name missing from the allow array (or the array is `[]`) |
| `no stdio servers or skills usable by this runtime` | Neither a valid server nor any `skills/<dir>/SKILL.md` — usually a typo'd skills path or SKILL.md placed directly in `skills/` |
| `http MCP server (unsupported in this phase)` | Server def has `url` or `type:"http"` |
| `disabled in manifest` / `no command` | Server-level: `enabled:false`, or a def without `command` |
| `plugins root unreadable: …` | `plugins/` itself missing or unreadable |

Manifest JSON syntax errors make `readJson` return null → surfaces as
"no plugin.json manifest". Validate the JSON before blaming the location.

## 7. Complete minimal example

Produce exactly this (adapt the name) and it will load:

```
plugins/greeter/0.1.0/.canagent-plugin/plugin.json
plugins/greeter/0.1.0/README.md
plugins/greeter/0.1.0/skills/greeting/SKILL.md
```

plugin.json — the minimal manifest from step 2. SKILL.md:

```markdown
---
name: greeting
description: Convention for warm one-line greetings in CanAgent replies.
---

<!-- Trigger: greet the user politely, add a friendly greeting line -->

# Greeting convention

Start the first reply of a session with a single warm sentence. Never stack
more than one greeting. Skip it entirely in error-only exchanges.
```

Then step 4 (allow) + step 5 (verify) with `greeter` in place of the example
name. If both checks pass, the plugin is done.
