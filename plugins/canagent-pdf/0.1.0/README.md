# canagent-pdf

A PDF workbench for CanAgent. It ships one skill, `pdf-workbench`, that walks
the agent through the four everyday PDF jobs: writing new PDFs (reports,
summaries, generated documents), pulling text back out of existing ones,
stitching or splitting files, and turning pages into images for visual
inspection. Every workflow ends with the same discipline: check the file
actually exists, sanity-check its size and page count, and spot-check the
content before reporting success.

The skill does not bundle binaries. It tells the agent how to drive the
machine's Python environment (the same interpreter CanAgent already detects —
project `.venv` first, then `python`, then `py -3` on Windows) with a small
set of well-known pip packages, how to verify they are importable before
relying on them, and what to do honestly when a job is not possible (for
example, extracting text from a scan without OCR).

## What it covers

- **Generate** — build a PDF from a Python script (reportlab primary,
  fpdf2 fallback), then verify page count, file size, and extractable text.
- **Extract** — pull text per page or whole-file; plain-language handling of
  scanned PDFs (no text layer → OCR is required, and that is stated up front).
- **Merge / split** — combine several PDFs or carve page ranges out of one,
  with output verification.
- **Render** — rasterize pages to PNG for eyeball checks (PyMuPDF primary,
  pdf2image + Poppler as the documented fallback and its extra dependency).

## Enabling the plugin

CanAgent loads plugins from `plugins/<name>/<version>/` and gates them with
the `plugins.allow` list in settings. Add `"canagent-pdf"` to that array and
reload; an explicit `plugins.allow` array is the complete allow list, so the
plugin only loads when its name is in it. Once loaded, the `pdf-workbench`
skill appears in the agent's AVAILABLE SKILLS line and is loaded on demand
via the `skill` tool (or auto-injected when the task text matches its
trigger words).
