---
name: authoring-skills
description: Author skills for this host — the exact SKILL.md format the loader parses, where skills live, discovery precedence and shadowing, the size cap and truncation behavior, the Trigger comment convention, and a draft-place-verify-test checklist.
---

# Authoring skills for this host

A skill is a folder containing a `SKILL.md` — a markdown instruction pack that
guides HOW a task is done. The system prompt carries only a one-line discovery
entry per skill; the full body is loaded on demand through the `skill` tool,
and a mechanical matcher can auto-load the best-matching skill at turn start.
Cheap in context, deep at the moment of need.

## 1. The SKILL.md format the loader actually parses

The body may start with a `---` fenced frontmatter block. The parser is a
small, dependency-free line scanner that reads exactly two keys — everything
else in the frontmatter is ignored:

- `name:` — first occurrence wins; surrounding quotes are stripped.
- `description:` — first occurrence wins; quotes stripped; a YAML folded or
  literal scalar (`description: >` or `|`) is supported: the indented lines
  below it are joined with spaces into one string.

Everything after the frontmatter is the body and is what the model receives
when the skill loads.

Fallbacks when a field is missing:
- No `name` → the skill folder's basename becomes the name.
- No `description` → for plugin skills the description is empty (shown as
  "no description"); for workspace and local skills, the first non-comment
  markdown line (a heading's text or a prose line, markup stripped) becomes
  the description.

Both name and description are truncated for the discovery line — descriptions
are cut at 160 characters — so put the essentials first and keep the
description a single dense line that says WHEN to use the skill.

Case-insensitive lookup matches the skill name exactly first, then falls back
to the folder basename, so keep the folder name and the `name` field aligned.

## 2. Where skills live — three sources

1. **Plugin skills** — each loaded plugin contributes the skill folders found
   under its manifest's skills directory (default `skills/` inside the plugin
   version directory; a plugin can point elsewhere with a manifest `skills`
   path). A folder counts only if it contains a `SKILL.md` directly.
2. **Workspace skills** — `<active workspace>/.canagent/skills/<skill>/SKILL.md`.
   Procedural knowledge that belongs to one project lives with that project.
3. **Local engine skills** — `<engine root>/skills/<skill>/SKILL.md`. Plain
   markdown is enough here: no frontmatter required (name = folder name, and a
   description is derived from the first usable line), plus an HTML
   `<!-- Trigger: … -->` line for auto-injection.

## 3. Discovery precedence and shadowing

Skills from all three sources merge into one registry in the order above
(plugin skills, then workspace, then local). The FIRST time a name is seen it
wins: a plugin skill shadows a workspace skill with the same name, which
shadows a local skill. Later duplicates are silently dropped — never rely on
duplicated names for layering; give each skill a unique name.

The discovery section lists at most 60 skills, one line each
(`- name (plugin:source) — description`); anything beyond that is summarized
as a count. Keep names and descriptions informative, because the discovery
line is all the model sees until a skill loads.

## 4. Size cap and what happens when it is exceeded

`skillMaxChars` in config caps a rendered skill body (default 12,000
characters). A body longer than the cap is NOT rejected: it is truncated at
the cap and an explicit tail is appended telling the model it was truncated
and to reference the files under the skill directory for the rest. The
rendered output also carries the skill's absolute directory and, when a
`scripts/` subfolder exists next to `SKILL.md`, its absolute path — so bundled
scripts resolve without guessing. Design each skill to fit within the cap:
put the workflow in the body, bulk material in sibling files.

## 5. The Trigger comment — mechanical auto-injection

On-demand loading never self-triggers reliably on small models, so at turn
start the host scores each skill against the task text. It reads the first
2,000 characters of `SKILL.md` looking for `<!-- Trigger: … -->`, extracts the
distinctive words inside (stop-words and generic verbs are excluded; tokens
are five-plus characters; plurals and `-ing/-ed/-tion/-ment` suffixes are
matched by stem), and auto-loads the best skill when at least two
distinctive trigger words appear in the task. Write the trigger as a concrete
phrase of your skill's distinctive nouns: `<!-- Trigger: docx conversion,
Word document, reference tables -->`, not generic verbs.

## 6. Commands, honestly

The manifest interface declares a `commands` directory field, but the current
loader never consumes it — no command loading is implemented in this runtime.
Skills are the only instruction surface this host registers. Author
procedures as skills; do not ship a `commands/` folder expecting it to load.

## 7. Authoring checklist

1. **Draft** — write the body as a step-by-step workflow with the real
   commands, paths and pitfalls; add frontmatter `name` (unique across all
   three sources) and a one-line `description` stating WHEN to use it; add a
   `<!-- Trigger: … -->` comment with two-plus distinctive nouns near the top;
   keep the body within the size cap; put supporting scripts/files next to
   `SKILL.md` (a `scripts/` subfolder path is exposed automatically).
2. **Place** — project-specific knowledge → `<workspace>/.canagent/skills/`;
   reusable knowledge shipped to others → a plugin `skills/` folder inside a
   versioned plugin with a valid manifest; engine-wide knowledge → the engine
   `skills/` directory.
3. **Verify discovery** — confirm the folder contains `SKILL.md` directly
   (not nested deeper); reload; check the skill appears with the right name,
   source and a non-empty description, and that no same-named skill from a
   higher-precedence source shadows it.
4. **Trigger-test** — phrase a realistic task using the trigger words and
   confirm the skill auto-loads (or that the `skill` tool retrieves it by
   exact name); confirm the body renders untruncated and its script paths
   resolve.
5. **Keep it honest** — skills are knowledge, not bypasses: every guard,
   permission and verification step still applies on top of a loaded skill.
