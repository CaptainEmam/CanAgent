#!/usr/bin/env node
"use strict";

/**
 * Package 12 Phase B — TDD Tests for `src/agent/taskplan.ts`:
 *  1) Deep Tree Test (3 levels):
 *     - Preserves dunder filenames (`__init__.py`, `__main__.py`) without
 *       stripping leading `__` as Markdown bold, while still stripping
 *       symmetric `**bold**` / `__bold__`.
 *     - Resolves 3-level nested directory indentation (`frontend/src/app.js`,
 *       `app/models/__init__.py`, `team_tracker/app/models/user.py`) and pops
 *       parent dirs cleanly when indentation decreases.
 *     - NEVER merges same-basename files from different directories
 *       (`app/models/user.py` vs `app/schemas/user.py`, and
 *       `app/models/__init__.py` vs `app/schemas/__init__.py`).
 *  2) Flat Plan Regression Test:
 *     - Verifies flat multi-line, semicolon, comma, bulleted, and checkbox
 *       plans without indentation continue parsing identically.
 */

const { parseCanonicalPlanFiles, normalizePlanPath } = require("../dist/agent/taskplan.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.error("FAIL  " + msg);
  }
}

console.log("── Package 12 Phase B Task Plan Parser Tests ──");

// ── 1) Dunder protection vs symmetric Markdown emphasis in normalizePlanPath
assert(
  normalizePlanPath("__init__.py") === "__init__.py",
  `pkg12b-1a: preserves leading '__' in __init__.py (got: ${normalizePlanPath("__init__.py")})`,
);
assert(
  normalizePlanPath("__main__.py") === "__main__.py",
  `pkg12b-1b: preserves leading '__' in __main__.py (got: ${normalizePlanPath("__main__.py")})`,
);
assert(
  normalizePlanPath("app/models/__init__.py") === "app/models/__init__.py",
  `pkg12b-1c: preserves path with __init__.py (got: ${normalizePlanPath("app/models/__init__.py")})`,
);
assert(
  normalizePlanPath("**app/main.py**") === "app/main.py",
  `pkg12b-1d: still strips symmetric **bold** markdown (got: ${normalizePlanPath("**app/main.py**")})`,
);
assert(
  normalizePlanPath("__README.md__") === "README.md",
  `pkg12b-1e: still strips symmetric __bold__ markdown (got: ${normalizePlanPath("__README.md__")})`,
);

// ── 2) Deep Tree Test (3 levels, sibling dirs with identical basenames, dedent)
{
  const deepTree = [
    "app/",
    "  models/",
    "    __init__.py: pending",
    "    user.py: pending",
    "  schemas/",
    "    __init__.py: pending",
    "    user.py: created",
    "frontend/",
    "  src/",
    "    app.js: pending",
    "    styles.css: pending",
    "  index.html: pending",
    "requirements.txt: done",
  ].join("\n");

  const entries = parseCanonicalPlanFiles(deepTree);
  const paths = entries.map((e) => e.path);
  const byPath = Object.fromEntries(entries.map((e) => [e.path, e.status]));

  assert(
    entries.length === 8,
    `pkg12b-2a: 3-level tree produces all 8 distinct files without merging (got ${entries.length}: ${paths.join(", ")})`,
  );
  assert(
    byPath["app/models/__init__.py"] === "pending",
    `pkg12b-2b: resolves 3-level app/models/__init__.py intact (got keys: ${paths.join(", ")})`,
  );
  assert(
    byPath["app/schemas/__init__.py"] === "pending",
    "pkg12b-2c: keeps app/schemas/__init__.py separate from app/models/__init__.py",
  );
  assert(
    byPath["app/models/user.py"] === "pending" && byPath["app/schemas/user.py"] === "created",
    `pkg12b-2d: keeps app/models/user.py and app/schemas/user.py distinct with independent statuses (models=${byPath["app/models/user.py"]}, schemas=${byPath["app/schemas/user.py"]})`,
  );
  assert(
    byPath["frontend/src/app.js"] === "pending" && byPath["frontend/src/styles.css"] === "pending",
    "pkg12b-2e: resolves 3-level frontend/src/app.js and frontend/src/styles.css",
  );
  assert(
    byPath["frontend/index.html"] === "pending" && byPath["requirements.txt"] === "done",
    "pkg12b-2f: dedents cleanly from frontend/src/ -> frontend/index.html -> root requirements.txt",
  );
  assert(
    !paths.some((p) => p.includes("init__.py") && !p.includes("__init__.py")),
    `pkg12b-2g: zero corrupted 'init__.py' entries (got: ${paths.join(", ")})`,
  );
}

// ── 3) Deep Tree with combined-segment folder header (`app/models/`) + top wrapper
{
  const session5Tree = [
    "team_tracker_final/",
    "  requirements.txt: pending",
    "  app/models/",
    "    __init__.py: pending",
    "    user.py: pending",
    "  app/schemas/",
    "    __init__.py: pending",
    "    user.py: pending",
    "  frontend/",
    "    src/",
    "      app.js: pending",
    "  __main__.py: pending",
  ].join("\n");

  const entries = parseCanonicalPlanFiles(session5Tree);
  const paths = entries.map((e) => e.path);
  assert(
    entries.length === 7 &&
      paths.includes("team_tracker_final/requirements.txt") &&
      paths.includes("team_tracker_final/app/models/__init__.py") &&
      paths.includes("team_tracker_final/app/models/user.py") &&
      paths.includes("team_tracker_final/app/schemas/__init__.py") &&
      paths.includes("team_tracker_final/app/schemas/user.py") &&
      paths.includes("team_tracker_final/frontend/src/app.js") &&
      paths.includes("team_tracker_final/__main__.py"),
    `pkg12b-3a: resolves real Session 5 nested tree with multi-segment dir headers (got: ${paths.join(", ")})`,
  );
}

// ── 4) Flat Plan Regression Test (zero indentation — legacy compatibility)
{
  const flatMultiLine = [
    "requirements.txt: done",
    "app/main.py: created",
    "app/models/user.py: edited",
    "tests/test_api.py: pending",
  ].join("\n");
  const r1 = parseCanonicalPlanFiles(flatMultiLine);
  assert(
    r1.length === 4 &&
      r1[0].path === "requirements.txt" && r1[0].status === "done" &&
      r1[1].path === "app/main.py" && r1[1].status === "created" &&
      r1[2].path === "app/models/user.py" && r1[2].status === "edited" &&
      r1[3].path === "tests/test_api.py" && r1[3].status === "pending",
    "pkg12b-4a: flat multi-line plan parses identically",
  );

  const flatSemi = "a.py: pending; b.py: created; tests/test_a.py: verified";
  const r2 = parseCanonicalPlanFiles(flatSemi);
  assert(
    r2.length === 3 && r2[0].path === "a.py" && r2[1].path === "b.py" && r2[2].path === "tests/test_a.py" && r2[2].status === "verified",
    "pkg12b-4b: flat semicolon-separated plan parses identically",
  );

  const flatComma = "app/main.py: pending, tests/test_main.py: done";
  const r3 = parseCanonicalPlanFiles(flatComma);
  assert(
    r3.length === 2 && r3[0].path === "app/main.py" && r3[1].path === "tests/test_main.py" && r3[1].status === "done",
    "pkg12b-4c: flat comma-separated plan parses identically",
  );

  const flatCheckboxes = "- [x] app/main.py\n- [ ] tests/test_auth.py\n- `README.md`: created";
  const r4 = parseCanonicalPlanFiles(flatCheckboxes);
  assert(
    r4.length === 3 &&
      r4[0].path === "app/main.py" && r4[0].status === "verified" &&
      r4[1].path === "tests/test_auth.py" && r4[1].status === "pending" &&
      r4[2].path === "README.md" && r4[2].status === "created",
    "pkg12b-4d: flat bulleted/checkbox/backtick plan parses identically",
  );
}

console.log(`\nPackage 12 Phase B tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
