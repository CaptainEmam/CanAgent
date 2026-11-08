# canagent-spreadsheets

A spreadsheet workbench for CanAgent. It ships one skill,
`spreadsheet-workbench`, that teaches the agent to read, author and edit
xlsx and csv files through the machine's Python environment using openpyxl
(plus the standard library for csv). The skill's center of gravity is not
"make a file" but "make a file that is right": formulas must actually
recalculate, row counts and value types must survive the write, and every
job ends with explicit integrity checks whose results are reported to the
user.

No binaries ship with the plugin. The skill explains how to check that
openpyxl is importable before relying on it, how to work around the fact
that openpyxl never evaluates formulas itself (recompute expected values in
the script and assert, or use LibreOffice headless when it happens to be
installed), and what can honestly be done with macro-enabled and legacy
formats.

## What it covers

- **Read** — cell values, ranges, sheet lists, and the difference between
  reading formulas and reading their cached results.
- **Author** — new workbooks with headers, styling, live formulas, and
  native charts (bar, line, pie) via openpyxl.
- **Edit** — modify existing workbooks without destroying formulas or
  formatting elsewhere in the sheet.
- **CSV** — read, transform and write csv with the standard library,
  including round-trips to xlsx.
- **Verify** — formula recalculation strategy, row-count and dtype
  sanity checks, and honest limits for .xlsm / .xls / .ods.

## Enabling the plugin

CanAgent discovers plugins under `plugins/<name>/<version>/` and applies the
`plugins.allow` array from settings as the complete allow list — append
`"canagent-spreadsheets"` to it and reload the session. After loading, the
`spreadsheet-workbench` skill shows up in the agent's AVAILABLE SKILLS
discovery line and is pulled in through the `skill` tool, or auto-injected
when the task text matches its trigger words.
