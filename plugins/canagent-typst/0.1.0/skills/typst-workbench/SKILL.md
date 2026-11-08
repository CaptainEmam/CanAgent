---
name: typst-workbench
description: Drive the Typst engine to typeset technical work — write .typ markup, compile to PDF, read and fix compiler diagnostics, and render pages to images for visual checks.
---

<!-- Trigger: typeset a paper, thesis, report, poster or handout in typst; compile a .typ document to pdf; fix typst compile errors and diagnostics; render typst pages as images; write typst math equations, tables, outlines or posters. -->

# Typst workbench

Typst is a markup-based typesetting engine with a single fast CLI. This skill
covers the whole loop: check the toolchain, write markup, compile, repair,
and eyeball the result.

## Capability map

| Goal | How it is done here |
|---|---|
| Documents, papers, theses | One `.typ` file (or a root file importing others); headings auto-build the outline |
| Math | Inline `$x^2$` and block `$ ... $` markup; no separate formula pipeline |
| Tables | The `table()` function; grid-based layout when borders/headers differ |
| Posters, slides, letters | Page-setup block (`#set page(...)`) plus layout functions |
| Output | `typst compile` produces PDF; `--format png` rasterizes pages |

Everything below is CLI work — no editor, no daemon, no watch server required.

## 1. Environment check

Run once before anything else:

```
typst --version
```

- Prints `typst <version>` → good; note the version and move on.
- "not recognized" / not found → the CLI is missing. Primary install path on
  Windows (this agent runs on Windows):

  ```
  winget install --id Typst.Typst
  ```

  After install, a NEW shell is usually needed for PATH to refresh; re-run
  `typst --version` in a fresh call. If winget is unavailable, `cargo install
  typst-cli` and `scoop install typst` are the documented alternatives.
- If the user gave an explicit path to the executable, use that path verbatim
  instead of bare `typst`.

Never try to fix a typesetting task by installing packages into a Python venv —
Typst is self-contained; fonts and packages are resolved by the compiler itself.

## 2. Compile workflow

The core loop, in order:

1. **Write** the source as a `.typ` file in the workspace (UTF-8). Prefer one
   root file; split chapters into imported modules only when the document is
   genuinely large.
2. **Compile**:

   ```
   typst compile report.typ
   ```

   Output lands next to the source as `report.pdf`.
3. **On failure** the CLI prints a diagnostic with an exact line and column,
   the offending source span, and a hint. ALWAYS open the `.typ` file and READ
   the cited lines before editing. Typical families:
   - *unknown variable* — a name is misspelled or a package/module was not
     imported at the top.
   - *expected X, found Y* — markup punctuation (brackets, `$` fences,
     parentheses) is unbalanced near the cited spot.
   - *file not found* — an `#image("…")` or `#include "…"` path is wrong
     relative to the `.typ` file's own directory, not the shell's cwd.
4. Fix precisely at the cited location, then re-compile. One fix per round
   for cascades: the first diagnostic is real, later ones are often noise
   caused by the first.
5. Iterate until the command exits clean. Report the page count of the PDF.

Useful flags: `typst compile --root <dir> file.typ` when assets live outside
the source's folder; `--font-path <dir>` for local font files.

## 3. Rendering pages for visual checks

PDF success does not mean the layout looks right. Rasterize and inspect:

```
typst compile --format png --pages 1 report.typ page
```

This writes `page-1.png` (page selection via `--pages`, or `--pages 1,3` for
several). Then Read the PNG image and check:

- margins and page size match the intent (posters/slides usually need custom
  `#set page(width: ..., height: ..., margin: ...)` at the top);
- equations are not overfull or clipped;
- table columns are not squeezed;
- fonts look correct (missing glyphs render as boxes — a font-family issue).

Re-render after each layout change. A visual check closes the loop; a clean
compile alone does not.

## 4. Markup snippets

**Math.** Inline sits between single `$`; block math gets spaces after the
opening fence:

```typst
Euler's identity: $e^(i pi) = -1$.

$ sum_(k=1)^n k = (n(n+1)) / 2
```

Fractions are written with `/`, sub/superscripts with `_`/`^`, and `_(...)`
groups multi-character parts. Greek letters and operators are named
(`alpha`, `pi`, `sum`, `integral`).

**Table.**

```typst
#table(
  columns: (auto, 1fr, auto),
  table.header([Metric], [Value], [Unit]),
  [Speed], [$v = 12.4$], [m/s],
  [Mass], [80], [kg],
)
```

`columns` controls the track sizes; `1fr` stretches. `table.header` repeats
across page breaks automatically.

**Structure.** Headings are `=`, `==`, `===`; `#outline(title: [Contents])`
builds a clickable table of contents from them; `#pagebreak()` forces a new
page. Set document-wide defaults once, at the very top:

```typst
#set page(paper: "a4", margin: 2.5cm)
#set text(font: "New Computer Modern", size: 11pt)
#set par(justify: true)
```

**Poster/slide page geometry** — override the paper with explicit dimensions,
e.g. `#set page(width: 50cm, height: 70cm, margin: 1.5cm)`.

## 5. Verification checklist

Before declaring a typesetting task done, confirm every line:

- [ ] `typst --version` succeeded (toolchain present).
- [ ] `typst compile` exits 0 with no diagnostics.
- [ ] Every error round fixed the EXACT line/col the compiler cited (no
      blind rewrites).
- [ ] PDF exists next to the root `.typ` file with a plausible page count.
- [ ] At least one page rendered to PNG and visually inspected (margins,
      math, tables, fonts).
- [ ] No leftover scratch files (`page-*.png` etc.) unless the user wants
      them; ask or clean up.

Failure modes to avoid: editing source without reading the diagnostic; trusting
a compile success without rendering; assuming fonts the machine may not have.
