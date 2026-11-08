---
name: pdf-workbench
description: "Build, read, merge, split and rasterize PDFs — NATIVE pdf_create/info/extract/merge/split tools first, Python recipes as fallback — with verification at every step and honest limits for scanned files."
---
<!-- Trigger: extract text from pdf pages, merge or split pdf files, generate a pdf report, render pdf pages to png images, scanned pdf needs ocr -->

# PDF Workbench

Practical recipes for the four everyday PDF jobs, executed by you with your
own bash/write/read tools against the machine's Python. Nothing here is a
black box: you write the script, run it, and then PROVE the output is good
before telling the user it is done.

Windows note: the bash tool runs cmd.exe on this platform — double quotes,
backslash paths, and `python` (never `python3`).

## NATIVE TOOLS FIRST (5.1 — use these BEFORE any Python recipe)

The `pdf` built-in plugin ships REAL native tools — reach for them FIRST and
fall back to the Python recipes below ONLY for what they do not cover
(rendering to images, OCR):

| Tool | What it does | Notes |
|---|---|---|
| `pdf_create` | text PDF from `pages` array (A4, word-wrapped, title) | standard fonts = WinAnsi: non-Latin chars become `?` and the tool REPORTS the count — Arabic text needs the Python path below |
| `pdf_info` | page count, title/author, encrypted flag, bytes | cheapest way to sanity-check any PDF |
| `pdf_extract_text` | real text extraction, `from`/`to` page ranges | scanned/image-only PDFs return an honest "(no extractable text)" — that is your OCR signal |
| `pdf_merge` | 2+ PDFs → one, order = inputs order | |
| `pdf_split` | "1-3,5" → single-page `*_p<N>.pdf` files | |

All of them jail paths inside the workspace and verify honestly — chain them:
`pdf_create` → `pdf_info` (pages) → `pdf_extract_text` (spot-check) before
claiming done.

## Capability map

| Job | Primary tool | Fallback |
|---|---|---|
| Merge / split / page ops | `pypdf` | — |
| Text extraction | `pypdf` | `pymupdf` (fitz) |
| Generate a PDF | `reportlab` | `fpdf2` |
| Render pages to images | `pymupdf` | `pdf2image` (needs Poppler) |

Scanned PDFs have no text layer — extraction returns empty and only OCR
(e.g. `pytesseract` plus the Tesseract executable) can recover the words.
Do not fake a result; say plainly that OCR is required and ask before
installing heavy dependencies.

## 0. Environment check (always first)

The runtime already resolves the interpreter for you: a project `.venv`
wins, then bare `python`, then `py -3`. A venv is effectively active, so
plain `python` / `pip` resolve into it. Before any workflow, verify the
packages you are about to trust are actually importable:

```bash
python -c "import pypdf, reportlab; print('ok')"
```

If an import fails, install it explicitly and re-check:

```bash
pip install pypdf reportlab
python -c "import pypdf, reportlab; print('ok')"
```

One import probe per package set, run before writing the real script — a
30-second check that saves a failed run later. If pip itself cannot install
(network restrictions, permissions), stop and tell the user what is missing;
do not ship unverified workarounds.

## 1. Generate a report

Primary path: `reportlab`. Build the PDF from a small script, never by
hand-crafting bytes.

1. Write a script (with your `write` tool) that uses `reportlab` —
   `canvas` for precise layouts, `platypus` (`SimpleDocTemplate`, paragraphs,
   tables, spacers) for flowing reports. Keep the output path a variable.
2. Run it: `python make_report.py`
3. Verify (see checklist below): file exists, size is not 0, page count
   matches expectations, and a text probe finds known phrases from the
   content on the expected pages.

Sketch of the verification probe (this pattern, your own values):

```python
from pypdf import PdfReader
r = PdfReader("out/report.pdf")
print(len(r.pages), "pages")
t = r.pages[0].extract_text() or ""
assert "Quarterly Summary" in t, "title text missing on page 1"
```

Fallback: if `reportlab` cannot be installed, `fpdf2` covers the same job
with a simpler API (`FPDF`, `add_page`, `cell`, `output`). Rewrite the
script for the library that is actually present rather than fighting a
missing one.

## 2. Extract text

```python
from pypdf import PdfReader
r = PdfReader("input.pdf")
for i, page in enumerate(r.pages):
    print(f"--- page {i+1} ---")
    print(page.extract_text() or "(no text layer)")
```

Honest failure handling: if pages come back empty or near-empty, the file
is most likely scanned images. Check yourself before concluding — a page
with images and no extractable characters is the signature. Then tell the
user directly: the words live in pixels, OCR is the only way to get them,
and it needs `pytesseract` plus a Tesseract binary which may not be on the
machine. Offer the OCR route; never present an empty extraction as success.

## 3. Merge and split

Merge, keeping order as given:

```python
from pypdf import PdfWriter, PdfReader
w = PdfWriter()
for f in ["a.pdf", "b.pdf", "c.pdf"]:
    for p in PdfReader(f).pages:
        w.add_page(p)
with open("merged.pdf", "wb") as fh:
    w.write(fh)
```

Split — one range out, or burst every page to its own file:

```python
r = PdfReader("big.pdf")
w = PdfWriter()
for i in range(4, 9):          # pages 5..9 (0-based, end-exclusive)
    w.add_page(r.pages[i])
with open("chunk_5_9.pdf", "wb") as fh:
    w.write(fh)
```

After either operation, open the result with `PdfReader` and assert the
page count: merged == sum of inputs; extracted range == its length. Verify
the page ORDER on a merge by spot-checking one distinctive phrase per source
file in the merged text.

## 4. Render pages to images

Primary path: `pymupdf` (import name `fitz`) — pure pip install, no
external binaries:

```python
import fitz
doc = fitz.open("report.pdf")
page = doc[0]
pix = page.get_pixmap(dpi=150)
pix.save("page1.png")
```

Fallback: `pdf2image` (`convert_from_path`) works well but requires the
Poppler utilities on PATH — an extra system dependency on Windows, so treat
it as the documented alternative, not the default.

Rendering is your eyes: convert the first page (or a suspicious page) to
PNG and view it with your `read` tool to confirm layout, fonts, and that
nothing rendered as garbage.

## 5. Verification checklist (every PDF you produce or modify)

Run all five before reporting success; a single failure means fix and rerun:

1. **Exists** — the output path is present on disk (stat it, don't assume).
2. **Opens** — `PdfReader` loads it without raising.
3. **Page count** — matches what the task implies (expected N pages,
   merged total, range length).
4. **Text spot-check** — at least one phrase you know is in the content
   appears in extracted text (skip only for deliberately image-only output,
   and say so).
5. **Size is sane** — not 0 bytes, not absurdly large (a text-only report of
   megabytes means something went wrong, e.g. embedded images repeated).

Report the numbers (pages, bytes, spot-check hit) in your final answer so
the user sees evidence, not just a claim.
