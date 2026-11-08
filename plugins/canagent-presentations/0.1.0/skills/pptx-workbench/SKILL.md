---
name: pptx-workbench
description: Build and restyle .pptx decks with python-pptx — layouts, tables, images, speaker notes — plus render-to-image QA when soffice exists, and overflow checks.
---

<!-- Trigger: slide deck, pptx file, presentation slides, make a deck, restyle slides, speaker notes, deck to pdf, slide images, slide overflow, powerpoint build, pitch presentation, slideshow outline, kickoff slides, slide template, title slide, presentation software -->

# Pptx Workbench

A `.pptx` deck is a ZIP of XML parts plus media. Build and restyle it with
the `python-pptx` library, keep text inside its boxes, and prove the result
opens — and renders, when the machine allows it.

## NATIVE TOOL FIRST (5.4 — use this BEFORE any Python recipe)

The `presentations` built-in plugin ships a REAL native creation tool:

| Tool | What it does | Notes |
|---|---|---|
| `pptx_create` | 16:9 deck from a slides array — `{"title":"…","bullets":["…"],"notes":"…"}` per slide | FULL Unicode — Arabic verified natively inside the OOXML; speaker notes land in notesSlides |

Paths are jailed to the workspace; the deck's XML is verifiable (unzip
ppt/slides/*.xml and grep your strings) — do that before claiming done.
There is NO native reader/rasterizer: rendering slides to images for visual
QA stays with the soffice Python path below.

## Capability map

| Task | Possible? | How |
|---|---|---|
| New deck from a layout | yes | `python-pptx` slide layouts |
| Native tables, images, shapes | yes | `add_table`, `add_picture`, `add_shape` |
| Speaker notes | yes | `slide.notes_slide.notes_text_frame` |
| Recolor / resize text across a deck | yes | iterate shapes and runs |
| Read / extract deck text | yes | shape text frames per slide |
| Render slides to images | only with LibreOffice | soffice → PDF → images; else skip |
| Charts as real chart objects | partially | the library supports basic chart types; keep them simple |
| Animations, transitions, SmartArt | no | out of scope — say so |

## Setup

CanAgent resolves the interpreter: project `.venv` first, then `python`,
then `py -3`. Install the library:

```
python -m pip install python-pptx
```

Probe the render path once and remember the verdict:

```
soffice --version
```

## Workflow 1 — create a deck

Use the layouts that already exist in the default template: title slide,
title+content, section header, blank. Do not hand-position everything when a
layout gives you the placeholders for free.

```python
from pptx import Presentation
from pptx.util import Inches, Pt

prs = Presentation()          # 13.33 x 7.5 in widescreen by default
prs.slide_width = Inches(13.333)
prs.slide_height = Inches(7.5)

title = prs.slides.add_slide(prs.slide_layouts[0])
title.shapes.title.text = "Project Phoenix"
title.placeholders[1].text = "Kickoff — Q1 roadmap"
title.notes_slide.notes_text_frame.text = "Welcome; 20 min + questions."

body = prs.slides.add_slide(prs.slide_layouts[1])
body.shapes.title.text = "Three workstreams"
tf = body.placeholders[1].text_frame
tf.text = "Platform migration"
for line in ("Data unification", "Developer tooling"):
    tf.add_paragraph().text = line

# a native table
rows, cols = 3, 2
table_slide = prs.slides.add_slide(prs.slide_layouts[5])
gt = table_slide.shapes.add_table(rows, cols, Inches(1), Inches(2),
                                  Inches(11), Inches(3)).table
gt.cell(0, 0).text = "Workstream"
gt.cell(0, 1).text = "Owner"

# an image, aspect ratio preserved
table_slide.shapes.add_picture("chart.png", Inches(7), Inches(2),
                               height=Inches(3))

prs.save("deck.pptx")
```

Rules:

- Write **speaker notes on every slide** — even one line. A deck without
  notes fails the verification checklist.
- Keep bullets to short phrases, not sentences; the overflow heuristics
  below assume it.
- Pick layout placeholders by their index on the specific layout you chose
  (`placeholder_format.idx`), never by guessing.

## Workflow 2 — restyle an existing deck

### Before touching anything

Copy the original to `<name>_backup.pptx` beside it. Saving rewrites the
package, and shapes the library does not model (SmartArt, some charts,
grouped-media quirks) can degrade on round-trip. One open → many changes →
one save; never cycle open/save repeatedly.

### Sweep restyling

```python
from pptx import Presentation
from pptx.util import Pt
from pptx.dml.color import RGBColor

prs = Presentation("input.pptx")
ACCENT = RGBColor(0x1F, 0x4E, 0x79)

for slide in prs.slides:
    for shape in slide.shapes:
        if not shape.has_text_frame:
            continue
        for para in shape.text_frame.paragraphs:
            for run in para.runs:
                run.font.size = Pt(20 if run.font.size and run.font.size.pt > 24 else 18)
                run.font.color.rgb = ACCENT

prs.save("input.pptx")
```

Notes on theme-level restyling: the library can edit theme colors only by
rewriting `ppt/theme/theme1.xml` inside the ZIP — doable with care, but
verify hard afterward. Run-level sweeps (above) are the safe, honest
default when the user says "make the text bigger" or "use our blue".

## Workflow 3 — render-to-image QA loop

If `soffice --version` works:

1. `soffice --headless --convert-to pdf --outdir render "deck.pptx"`
2. Rasterize the PDF pages to PNGs with whatever the machine has (a
   `pdf2image`/poppler install, or another local tool).
3. **Look at the images** — read them as pictures. Check: text inside
   boxes, no clipped titles, tables not spilling off the slide edge,
   images not distorted.
4. Fix, rebuild, re-render. One fix cycle is normal; three means rethink
   the slide content, not the pixels.

If soffice is absent, **visual QA is unavailable — say that plainly** and
run the structural checks below only. Never describe how slides "look"
without having rendered them.

### Overflow discipline (always applies, render or not)

Text that cannot fit its placeholder is the most common deck defect, and it
is detectable structurally. Assert heuristics per shape before saving:

- Body placeholders: keep each bullet under ~90 characters and the
  placeholder's total text under ~6 paragraphs; more than that means split
  the slide.
- Titles: under ~70 characters on a 13.33-inch slide at default sizes.
- Table cells: short labels only; long prose belongs in notes or body text.
- Estimate fit: `len(text) * fontsize` against the shape's `width` and
  `height` in EMU — if your rough characters-per-line estimate times the
  line count exceeds the box height, shrink the text or the content.

When a real render exists, the render verdict overrides the heuristic.

## Verification checklist (run on every deliverable)

1. **Re-open test** — `Presentation("deck.pptx")` parses with no exception.
2. **Slide count** — matches the plan (no slide silently lost in restyling).
3. **Notes present** — every slide has non-empty notes text (or the ones
   missing it are deliberate and reported).
4. **Text spot-checks** — edited strings appear; no placeholder junk like
   "Click to add text" left in a delivered deck.
5. **Overflow pass** — heuristics asserted, or render inspected, per above.
6. **Render test** — if the soffice path exists, the PDF converts without
   error and page count equals slide count.

Report any check you could not run (e.g. no render path) rather than
claiming a clean bill.
