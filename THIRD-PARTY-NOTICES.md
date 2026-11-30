# THIRD-PARTY NOTICES — CanAgent

This file lists every third-party component that ships with, is embedded in,
or is vendored inside CanAgent, together with its license. Each component is
used and distributed in compliance with its own license terms.

CanAgent's own source code (the `src/`, `ui/app.js`, `ui/index.html`,
`ui/styles.css`, `electron/` trees — excluding the vendored files listed
below) is original work: © 2026 CanAgent — All rights reserved.

---

## Vendored runtime libraries (shipped inside the application)

### xterm.js
- **Used for**: the embedded Terminal panel (`ui/vendor/xterm.js`, `ui/vendor/xterm.css`).
- **License**: MIT — full notice in [`ui/vendor/LICENSE-xterm.txt`](ui/vendor/LICENSE-xterm.txt).
- **Copyright**: © 2014-2026 The xterm.js authors (derived from term.js,
  © 2012-2013 Christopher Jeffrey).
- **Home**: https://github.com/xtermjs/xterm.js

### @xterm/addon-fit
- **Used for**: auto-fitting the embedded terminal to its container
  (`ui/vendor/addon-fit.js`).
- **License**: MIT — full notice in [`ui/vendor/LICENSE-xterm.txt`](ui/vendor/LICENSE-xterm.txt).
- **Copyright**: © 2017-2026 xterm.js contributors.
- **Home**: https://github.com/xtermjs/xterm.js/tree/master/addons/addon-fit

### Lucide icons (lucide-static)
- **Used for**: the timeline tool icons — Thought, Read, Edit, Write,
  Terminal, Explore, Glob, Plan, Grep — as the official 24-grid SVG paths,
  rendered at 16px by `toolIcon()` in `ui/app.js`
  (`ui/vendor/lucide-tool-icons.js`).
- **License**: ISC — full text at
  https://github.com/lucide-icons/lucide/blob/main/LICENSE (ISC, identical in
  effect to MIT). Upstream license comment is preserved at the top of the
  vendored file and never stripped.
- **Copyright**: © 2022 Lucide Contributors.
- **Home**: https://lucide.dev

### @lydell/node-pty
- **Used for**: the real pseudo-terminal backend of the Terminal panel
  (npm dependency; bundled in the packaged app).
- **License**: MIT — notice included in its package directory (`node_modules/@lydell/node-pty/LICENSE`
  and, in packaged builds, inside the shipped `node_modules`).
- **Copyright**: © 2023-2026 Simon Lydell and contributors.
- **Home**: https://github.com/lydell/node-pty

### pdf-lib
- **Used for**: the `pdf` built-in plugin — creating text PDFs, merging and
  splitting (`src/plugins/pdf/`, npm dependency).
- **License**: MIT — notice included in its package directory
  (`node_modules/pdf-lib/LICENSE`).
- **Copyright**: © Hopding.
- **Home**: https://github.com/Hopding/pdf-lib

### docx
- **Used for**: the `documents` built-in plugin — creating .docx files
  (`src/plugins/docx/`, npm dependency).
- **License**: MIT — notice included in its package directory
  (`node_modules/docx/LICENSE`).
- **Copyright**: © dolanmiu and docx contributors.
- **Home**: https://github.com/dolanmiu/docx

### pptxgenjs
- **Used for**: the `presentations` built-in plugin — creating 16:9 .pptx
  decks (`src/plugins/pptx/`, npm dependency).
- **License**: MIT — notice included in its package directory
  (`node_modules/pptxgenjs/LICENSE`).
- **Copyright**: © pptxgenjs contributors.
- **Home**: https://github.com/gitbrent/PptxGenJS

### mammoth
- **Used for**: the `documents` built-in plugin — raw text extraction from
  existing .docx files (`src/plugins/docx/`, npm dependency).
- **License**: BSD-2-Clause — notice included in its package directory
  (`node_modules/mammoth/LICENSE`).
- **Copyright**: © mammoth contributors.
- **Home**: https://github.com/mwilliamson/mammoth.js

### exceljs
- **Used for**: the `spreadsheets` built-in plugin — reading, creating and
  appending .xlsx files (`src/plugins/xlsx/`, npm dependency).
- **License**: MIT — notice included in its package directory
  (`node_modules/exceljs/LICENSE`).
- **Copyright**: © exceljs contributors.
- **Home**: https://github.com/exceljs/exceljs

### pdfjs-dist (PDF.js legacy build)
- **Used for**: the `pdf` built-in plugin — text extraction from PDFs
  (`src/plugins/pdf/`, npm dependency).
- **License**: Apache-2.0 — notice included in its package directory
  (`node_modules/pdfjs-dist/LICENSE`).
- **Copyright**: © Mozilla and individual contributors.
- **Home**: https://github.com/mozilla/pdf.js

### Playwright
- **Used for**: the `browser` built-in plugin — launches and drives the
  managed (stealth) Chromium at RUNTIME (`src/plugins/browser/cdp.ts`).
  Shipped as an npm dependency (browser binaries resolve from
  `.tools/playwright/` or Playwright's own cache; those binaries keep their
  own licenses — Chromium: `LICENSES.chromium.html`). NOT development-time
  only: the browser side panel does not work without it (deep-audit 2026-11-12
  shipping-truth correction, AGENTS.md ownership law 5).
- **License**: Apache-2.0 — notice included in its package directory
  (`node_modules/playwright/LICENSE`).
- **Copyright**: © Microsoft.
- **Home**: https://playwright.dev

### web-tree-sitter
- **Used for**: the `ast_read` / semantic-edit toolchain — WASM-based
  incremental parsing of workspace files (`src/tools/ast-indexer.ts`, npm
  dependency; the parser falls back to regex scanning when the WASM runtime
  is absent).
- **License**: MIT — notice included in its package directory
  (`node_modules/web-tree-sitter/LICENSE`).
- **Copyright**: © 2018-2026 Max Brunsfeld and Tree-sitter contributors.
- **Home**: https://github.com/tree-sitter/tree-sitter/tree/master/lib/binding_web

### tree-sitter-python
- **Used for**: the Python grammar WASM loaded by `ast-indexer.ts`
  (`node_modules/tree-sitter-python/tree-sitter-python.wasm`, npm dependency).
- **License**: MIT — notice included in its package directory
  (`node_modules/tree-sitter-python/LICENSE`).
- **Copyright**: © 2016-2026 Max Brunsfeld and tree-sitter-python contributors.
- **Home**: https://github.com/tree-sitter/tree-sitter-python

### tree-sitter-javascript
- **Used for**: the JavaScript grammar WASM loaded by `ast-indexer.ts`
  (`node_modules/tree-sitter-javascript/tree-sitter-javascript.wasm`, npm
  dependency).
- **License**: MIT — notice included in its package directory
  (`node_modules/tree-sitter-javascript/LICENSE`).
- **Copyright**: © 2016-2026 Max Brunsfeld and tree-sitter-javascript
  contributors.
- **Home**: https://github.com/tree-sitter/tree-sitter-javascript

### Electron
- **Used for**: the desktop application shell (bundled under `.tools/electron/`).
- **License**: MIT — notice included in the bundle (`LICENSE`, `LICENSES.chromium.html`
  for the embedded Chromium, `LICENSES.html` for bundled libraries).
- **Copyright**: © Electron contributors.
- **Home**: https://www.electronjs.org

### Node.js
- **Used for**: the bundled JavaScript runtime shipped under `.tools/node-v22.17.0-win-x64/`
  and invoked directly at runtime by `canagent.cmd` and `electron/main.cjs`
  (`AGENTS.md` ownership law 5 — shipped runtime, NOT development-time only).
- **License**: MIT — notice included in the bundled Node.js distribution (`LICENSE`).
- **Copyright**: © OpenJS Foundation and Node.js contributors.
- **Home**: https://nodejs.org

### jszip (transitive dependency of `docx` / `pptxgenjs` / `exceljs`)
- **Used for**: ZIP container reading/writing inside the built-in office document
  engines (`.tools/office-engines/node_modules/jszip/` and `node_modules/jszip/`).
- **License**: Dual-licensed `(MIT OR GPL-3.0-or-later)` — **CanAgent explicitly
  elects and complies exclusively with the permissive MIT license branch**.
  Full notice in `jszip/LICENSE.markdown`.
- **Copyright**: © 2009-2016 Stuart Knightley, David Duponchel, Franz Buchinger,
  António Afonso.
- **Home**: https://stuk.github.io/jszip/

### buffers (transitive dependency of `exceljs` via `binary`)
- **Used for**: Buffer collection helper inside the built-in spreadsheet engine
  (`.tools/office-engines/node_modules/buffers/`).
- **License**: MIT/X11 (legacy 2011 `package.json` omits the `license` field;
  upstream `substack/node-buffers` is published under MIT/X11).
- **Copyright**: © James Halliday.
- **Home**: https://github.com/substack/node-buffers

### Bundled Office-Engine Transitive Packages
- The complete package-by-package inventory (versions and effective permissive
  licenses) of every third-party package shipped under
  `.tools/office-engines/node_modules/` is maintained in
  [`THIRD-PARTY-INVENTORY.md`](THIRD-PARTY-INVENTORY.md) and verified
  automatically by `npm run audit:licenses` (`scripts/audit-licenses.cjs`).

---

## Toolchain (development-time only — not part of the shipped product)

| Component | License | Copyright | Notes |
|---|---|---|---|
| TypeScript (bundled in `.tools/typescript/` or `devDependencies`) | Apache-2.0 | © Microsoft | https://www.typescriptlang.org |
| `@types/node` (bundled in `.tools/node-types/` or `devDependencies`) | MIT | © DefinitelyTyped contributors | https://github.com/DefinitelyTyped/DefinitelyTyped |

---

## Plugins directory

The `plugins/` directory contains ONLY first-party CanAgent plugins
(`canagent-*` — © 2026 CanAgent, all rights reserved) plus the agent's own
learning log. It is development reference and is NOT part of the shipped
product. There are no third-party plugins in this repository.

---

## Bundled fonts / icons
The Lucide tool-icon paths are bundled (`ui/vendor/lucide-tool-icons.js` —
see the "Lucide icons" entry above). No third-party fonts are bundled; the UI
uses system font stacks, and every other icon is inline original SVG artwork
(the one 16×16 outline family in `ui/app.js`).

---

## Compliance method
- Permissive-licensed code (MIT / Apache-2.0 / BSD / ISC / 0BSD / Zlib / Unlicense / BlueOak-1.0.0)
  is used as-is and accompanied by its copyright + license notice (above, in
  [`THIRD-PARTY-INVENTORY.md`](THIRD-PARTY-INVENTORY.md), or in-tree). It is
  never re-licensed or stripped.
- No GPL-only, LGPL, or AGPL component is vendored, linked, or bundled anywhere
  in CanAgent. Where an upstream transitive dependency is dual-licensed (such as
  `jszip` under `MIT OR GPL-3.0-or-later`), CanAgent explicitly elects and
  complies with the permissive MIT license branch. Compliance is enforced
  automatically in CI via `npm run audit:licenses`.
- No literal content (text, code, assets) from proprietary/closed products is
  included; authored documentation and plugins are original works.
