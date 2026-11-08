# canagent-documents

A Word-document workbench plugin for CanAgent. It ships one skill,
`docx-workbench`, that teaches the agent how to produce, modify, inspect and
convert `.docx` files using plain Python (the `python-docx` library) plus a
LibreOffice fallback for PDF conversion when one is installed on the machine.

## What the skill covers

- **Create** new documents from scratch: headings, body text with named
  styles, tables, simple formatting.
- **Edit** existing documents with the least damage possible: the skill
  explains the round-trip risk (saving through the library rewrites the
  document XML) and prescribes a backup-plus-verify routine.
- **Convert**: `.docx` → PDF via a headless LibreOffice call when available;
  the skill states honestly when this path does not exist on the host rather
  than pretending otherwise.
- **Extract** document text out to Markdown for reading, diffing or
  summarizing.
- **Comments and tracked changes**: an honest capability map of what the
  library can and cannot do here, so the agent does not promise work it
  cannot deliver.
- **Verify** every output: open-it-back checks, paragraph and table
  counting, and structural integrity assertions.

## Files

```
0.1.0/
├── .canagent-plugin/plugin.json     manifest
└── skills/docx-workbench/SKILL.md  the procedural knowledge
```

## How it loads

CanAgent discovers `skills/*/SKILL.md` under the plugin's version directory
and lists the skill by its frontmatter description. The skill body carries a
`<!-- Trigger: ... -->` line so the agent's task matcher can auto-load it
when the user's task involves Word documents.

## Requirements

- A Python interpreter (project `.venv` preferred — CanAgent resolves it
  automatically) with `python-docx` installed.
- Optional: LibreOffice (`soffice`) on PATH for PDF conversion.
