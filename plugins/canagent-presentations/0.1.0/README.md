# canagent-presentations

A slide-deck workbench plugin for CanAgent. It ships one skill,
`pptx-workbench`, that teaches the agent how to build new `.pptx` decks,
restyle existing ones, and check the result — structurally always, and
visually when a headless LibreOffice render path exists on the machine.

## What the skill covers

- **Create** decks with `python-pptx`: title and title+content layouts,
  native tables, images, and speaker notes on every slide.
- **Edit / restyle** existing decks in place: sweeping theme colors and
  font sizes across all slides, with a backup-first discipline.
- **Render-to-image QA**: convert the deck to PDF with `soffice --headless`
  and rasterize pages for a visual pass — when the tools exist; when they
  do not, the skill falls back to structural-only checks and says so
  instead of inventing a visual review.
- **Overflow discipline**: text must fit its boxes; the skill prescribes
  length heuristics per placeholder type so the agent catches overflow
  before the user does.
- **Verification**: slide counts, notes presence, render-without-error
  checks on every deliverable.

## Files

```
0.1.0/
├── .canagent-plugin/plugin.json     manifest
└── skills/pptx-workbench/SKILL.md  the procedural knowledge
```

## How it loads

CanAgent discovers `skills/*/SKILL.md` under the plugin's version directory
and lists the skill by its frontmatter description. The skill body carries a
`<!-- Trigger: ... -->` line so the agent's task matcher can auto-load it
when the user's task involves slide decks.

## Requirements

- A Python interpreter (project `.venv` preferred — CanAgent resolves it
  automatically) with `python-pptx` installed.
- Optional: LibreOffice (`soffice`) and a PDF-to-image tool for the visual
  QA loop.
