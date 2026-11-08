---
name: docx-workbench
description: Create, edit, inspect and convert Word .docx files with python-docx; honest limits on comments/track-changes and PDF conversion; verify every save.
---

<!-- Trigger: word document, docx file, edit report, create document, docx table, docx styles, convert docx pdf, extract document text, docx comments, tracked changes, revision marks, document integrity, corrupt docx -->

# Docx Workbench

A `.docx` file is a ZIP of XML parts. Everything below treats it that way:
build it with the `python-docx` library, never hand-edit XML unless the
library genuinely cannot express the change, and always re-open the result
to prove the file is still whole.

## NATIVE TOOLS FIRST (5.3 — use these BEFORE any Python recipe)

The `documents` built-in plugin ships REAL native tools — reach for them
FIRST and fall back to the Python recipes below ONLY for what they do not
cover (styles/tables/comments/tracked-changes authoring):

| Tool | What it does | Notes |
|---|---|---|
| `docx_create` | .docx from a title (H1) + paragraphs array | FULL Unicode — Arabic verified natively (XML text, no WinAnsi ceiling) |
| `docx_extract_text` | raw text of an existing .docx (mammoth) | cheap read-back; verify round trips before claiming done |

All of them jail paths inside the workspace. Editing an existing document
in place stays FORBIDDEN for the native path (round-trip rewrite risk —
see the recipes below for the cautious backup-then-verify Python flow).

## Capability map

| Task | Possible? | How |
|---|---|---|
| New document: headings, paragraphs, tables, styles | yes | `python-docx` directly |
| Edit text in an existing document | yes, with care | open → modify runs → save; verify after |
| Change formatting of existing text | yes | style objects and run-level font properties |
| Add / inspect tables | yes | `add_table`, cell iteration |
| Read / extract full text | yes | iterate paragraphs and tables |
| Convert to PDF | only if LibreOffice exists | `soffice --headless`; else say so honestly |
| Comments on runs | not via python-docx | raw XML surgery required — say so |
| True tracked changes (w:ins / w:del) | not via python-docx | raw XML surgery — do not fake it |
| Legacy `.doc` (pre-2007) | no | convert to `.docx` first with soffice, or decline |

## Setup

CanAgent resolves the interpreter for you: a project `.venv` wins, then
`python`, then `py -3`. Install the library into that interpreter:

```
python -m pip install python-docx
```

Quick availability probe for the PDF path (run once, remember the answer):

```
soffice --version
```

## Workflow 1 — create a document

Work top-down: page setup, styles, then content in order.

```python
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH

doc = Document()
section = doc.sections[0]
section.page_width, section.page_height = Cm(21), Cm(29.7)  # A4
section.left_margin = section.right_margin = Cm(2.5)

# restyle named styles once; every paragraph that uses them inherits it
normal = doc.styles["Normal"]
normal.font.name = "Calibri"
normal.font.size = Pt(11)

doc.add_heading("Quarterly Review", level=0)
doc.add_paragraph("Prepared by the analysis team.")

table = doc.add_table(rows=1, cols=3)
table.style = "Light Grid Accent 1"
for i, h in enumerate(["Metric", "Q3", "Q4"]):
    table.rows[0].cells[i].text = h
# note: new tables append at the body's end; to place one mid-document,
# insert a paragraph anchor first and move the table's XML element after it

doc.save("report.docx")
```

Rules:

- Prefer **named styles** over per-run formatting. Per-run tweaks are a
  maintenance trap and survive round-trips badly.
- Set table column widths on **every cell** of a column (Word stores widths
  per cell, not per column).
- After `save`, run the verification checklist below before reporting done.

## Workflow 2 — edit an existing document in place

### The round-trip risk (derive this, then respect it)

`python-docx` does not patch the original ZIP. When you `save()`, it
serializes the whole document model back out. Parts it parsed imperfectly —
complex section breaks, text boxes, headers/footers with exotic content,
content controls — can be silently flattened or dropped. Editing is
therefore a **lossy re-encode**, not an in-place tweak. Consequences:

1. Never edit the user's only copy. Copy to `<name>_backup.docx` beside the
   original first.
2. Minimal edits: open once, make all changes, save once. Repeated
   open/save cycles multiply the re-encode risk for zero benefit.
3. After every save, verify structure survived (checklist below) and diff
   paragraph count against the original.

### Editing recipe

```python
from docx import Document

doc = Document("input.docx")

before = len(doc.paragraphs)

for p in doc.paragraphs:
    if p.text.strip() == "OLD SENTENCE":
        # replace text run-by-run to preserve character formatting where you can
        if p.runs:
            p.runs[0].text = "NEW SENTENCE"
            for r in p.runs[1:]:
                r.text = ""
        else:
            p.text = "NEW SENTENCE"

assert len(doc.paragraphs) == before  # you edited, not deleted
doc.save("input.docx")
```

Prefer mutating existing runs over `p.text = ...`: assigning to
`paragraph.text` collapses the paragraph into one run and destroys all
character-level formatting (bold fragments, italics, hyperlinks become
plain).

## Workflow 3 — conversion and extraction

### docx → PDF

```
soffice --headless --convert-to pdf --outdir . "report.docx"
```

If `soffice --version` failed earlier, **the conversion is unavailable —
state that plainly** and offer alternatives (user converts manually; or
produce clean HTML/Markdown instead). Never claim a PDF you did not make.

### Extraction to Markdown

Walk the document body in order; emit `#`/`##` from heading styles, `|`
tables from table objects, plain paragraphs otherwise. This gives a readable
artifact for review and diffing. Skip headers/footers unless asked — they
drown the content.

## Comments and tracked changes — reality check

The library's official surface has **no API for comments and none for
tracked changes**. What this means in practice:

- Reading existing comments: possible only by unzipping the package and
  parsing `word/comments.xml` yourself — feasible for inspection.
- Adding comments, and producing real `w:ins`/`w:del` revision marks:
  requires hand-writing OOXML. It is error-prone and easy to corrupt the
  file with. If the user asks for genuine review-markup output, say the
  tooling here cannot produce it reliably; offer a plain-text change list
  or margin notes in the document body instead.
- Never simulate tracked changes by coloring text red — that is not a
  revision and will mislead the user.

## Verification checklist (run after every save or conversion)

1. **Re-open test** — `Document("out.docx")` raises nothing. A parse error
   means corruption: restore the backup, redo the edit smaller.
2. **Paragraph count** — equals the pre-edit count (or differs only by your
   deliberate additions/deletions).
3. **Table integrity** — every table still has its expected row × column
   shape; spot-check a few known cells.
4. **Text spot-checks** — the edited strings appear exactly once; nothing
   else vanished (compare a full-text dump before vs after).
5. **Size sanity** — output file is the same order of magnitude as the
   input; a 10× shrink usually means dropped parts.
6. **PDF path** — if you converted, the PDF exists, is non-trivial in size,
   and its page count is plausible for the document length.

Report failures honestly; restore from backup rather than shipping a
partially degraded document.
