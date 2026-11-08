# canagent-skills-dev

A developer-facing plugin that teaches the agent (and you) how skills are
authored for this host, grounded entirely in the host's own skill system.

## What it provides

- **Skill: `authoring-skills`** — the real SKILL.md format and lifecycle:
  - the exact frontmatter the loader parses (only `name` and `description`
    are read; other keys are ignored; quoted values and folded/literal block
    descriptions are supported) and the fallbacks applied when either is
    missing;
  - where skills live: plugin `skills/` directories, the active workspace's
    `.canagent/skills/`, and the engine's own `skills/` directory — plus the
    discovery precedence and the first-seen-wins shadowing rule on name
    collisions;
  - how skills reach the model: a one-line-per-skill discovery section in the
    system prompt (capped at 60 entries) with full bodies loaded on demand via
    the `skill` tool, the `skillMaxChars` size cap (default 12,000) and the
    explicit truncation behavior when a body exceeds it;
  - the `<!-- Trigger: … -->` comment convention that enables mechanical
    task→skill auto-injection (distinctive-word scoring, minimum match score);
  - the honest status of `commands`: the manifest interface reserves a
    `commands` field, but the current loader never consumes it — skills are
    the only instruction surface, so this skill explains what that means for
    authors instead of inventing unimplemented behavior;
  - a step-by-step authoring checklist: draft → place → verify discovery →
    trigger-test.

## Placement

This plugin ships skills only (no MCP servers), so the loader picks it up
through its `skills/` directory and the skill registry lists
`authoring-skills` for on-demand loading.
