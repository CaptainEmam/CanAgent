// F1 (2026-11-13, diagnosis table): `**/` matches ZERO or more dir segments.
// Live RCA: `glob **/*.py` returned "No files matched" while scraper.py sat
// in the project root — the old regex required at least one "/". Also:
// Windows `\` separators inside patterns are normalized to "/", and the
// DEPTH LAW (`*.py` matches at ALL levels, basename) is pinned by regression.
// F3 tests (dot-dir hiding / includeHidden) live in the F3 commit sections.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { TOOLS } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const globTool = TOOLS.find((t) => t.spec.name === "glob");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-glob-"));
const mk = (rel) => {
  const p = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, "x", "utf8");
};
// fixture: root file + subfolder + name WITH A SPACE + dot dir (F3) + src/**
mk("a.md");
mk("b.py");
mk("info file.md");
mk("src/x.ts");
mk("sub/c.py");
mk("sub/deep/d.md");
mk("a/b.py");          // for `a/**/b.py` zero-dir segment
mk("a/deeper/b.py");   // ...and the one-or-more case
mk("test_dir/x.txt");
// F3 fixtures: a dot DIRECTORY (hidden) + dot FILES (visible) + a dot segment target
mk(".hidden/e.md");
mk(".github/workflows/ci.yml");
fs.writeFileSync(path.join(cwd, ".gitignore"), "secret-token\n", "utf8");
fs.writeFileSync(path.join(cwd, ".env"), "secret-token\n", "utf8");
fs.writeFileSync(path.join(cwd, ".env.example"), "plain\n", "utf8");

const ctx = { cwd, approve: async () => true, status: () => {} };
const run = async (pattern, pathArg) => {
  const args = { pattern };
  if (pathArg !== undefined) args.path = pathArg;
  const r = await globTool.run(args, ctx);
  return String(r.output).split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("(+"));
};
const has = (arr, f) => arr.includes(f.replace(/\\/g, "/"));

(async () => {
  // (1) `**/*` reaches ROOT files (the live bug)
  let r = await run("**/*");
  assert(has(r, "b.py") && has(r, "a.md") && has(r, "info file.md"), "**/*: root files (b.py, a.md, name-with-space) are matched");
  assert(has(r, "sub/c.py") && has(r, "sub/deep/d.md") && has(r, "test_dir/x.txt"), "**/*: nested files still matched");

  // (2) `**/*.py` — root AND nested
  r = await run("**/*.py");
  assert(has(r, "b.py"), "**/*.py: root b.py matched (zero-dir segment)");
  assert(has(r, "sub/c.py"), "**/*.py: sub/c.py matched");
  assert(!r.some((f) => f.endsWith(".md") || f.endsWith(".ts") || f.endsWith(".txt")), "**/*.py: no non-.py leakage");

  // (3) `**/b.py` — explicit name after `**/`
  r = await run("**/b.py");
  assert(has(r, "b.py") && has(r, "a/b.py") && has(r, "a/deeper/b.py"), "**/b.py: root + a/ + a/deeper/ all matched");

  // (4) `src/**` — trailing bare ** still works
  r = await run("src/**");
  assert(has(r, "src/x.ts") && r.length === 1, "src/**: trailing ** matches files under src/");

  // (5) `a/**/b.py` — zero AND more segments between
  r = await run("a/**/b.py");
  assert(has(r, "a/b.py") && has(r, "a/deeper/b.py"), "a/**/b.py: zero-dir and multi-dir segments both match");

  // (6) braces `*.{py,md}` — alternation works, finds both extensions at root
  r = await run("*.{py,md}");
  assert(has(r, "b.py") && has(r, "a.md"), "*.{py,md}: brace alternation works");

  // (7) Windows `\` separators inside the PATTERN
  r = await run("sub\\*.py");
  assert(has(r, "sub/c.py") && r.length === 1, "sub\\*.py: backslash pattern normalized to /");

  // (8) DEPTH LAW (F2 pinned — no behavior change): single-star searches ALL levels
  r = await run("*.py");
  assert(has(r, "b.py") && has(r, "sub/c.py"), "*.py: depth law kept — finds sub/c.py too");
  r = await run("*.md");
  assert(has(r, "a.md") && has(r, "sub/deep/d.md"), "*.md: depth law kept — finds sub/deep/d.md too");

  // (9) description documents the depth law for the model
  assert(globTool.spec.description.includes("ALL levels") && globTool.spec.description.includes("zero or more directories"),
    "desc: glob spec documents depth law + zero-dir `**/`");

  // (10) name-with-a-space file is reachable in every pattern family
  r = await run("*info*");
  assert(has(r, "info file.md"), "*info*: name with a space matched");
  r = await run("**/*info*");
  assert(has(r, "info file.md"), "**/*info*: name with a space matched (was the empty-result bug)");

  console.log(fail === 0 ? `\nGLOB F1 TESTS: ${pass} PASS / 0 FAIL` : `\nGLOB F1 TESTS: ${pass} PASS / ${fail} FAIL`);

  // ── F3: dot-DIRECTORY hiding, dot FILES visible, one shared policy ──
  let p3 = 0, f3 = 0;
  const a3 = (cond, msg) => { if (cond) { p3++; console.log("PASS  " + msg); } else { f3++; console.log("FAIL  " + msg); } };

  // (11) `**/*` hides dot DIRS but keeps dot FILES
  r = await run("**/*");
  a3(!r.some((f) => f.startsWith(".hidden/")), "F3: .hidden/ contents excluded by default");
  a3(has(r, ".gitignore") && has(r, ".env.example"), "F3: dot FILES (.gitignore, .env.example) stay visible");
  a3(!r.some((f) => f.startsWith(".github/")), "F3: .github/ excluded by default");

  // (12) pattern naming a dot segment works WITHOUT includeHidden
  r = await run(".github/**/*.yml");
  a3(has(r, ".github/workflows/ci.yml"), "F3: .github/**/*.yml works without includeHidden");
  r = await run("**/.env");
  a3(has(r, ".env"), "F3: **/.env works without includeHidden");

  // (13) explicit includeHidden=true opt-in
  r = await run("**/*");
  a3(!has(r, ".hidden/e.md"), "F3: includeHidden absent → .hidden/e.md absent");
  const rH = await run("**/*");
  a3(rH.length === r.length, "F3: repeated default run is stable");
  const rHidden = await (async () => {
    const args = { pattern: "**/*", includeHidden: true };
    const out = await globTool.run(args, ctx);
    return String(out.output).split("\n").map((s) => s.trim()).filter(Boolean);
  })();
  a3(has(rHidden, ".hidden/e.md") && has(rHidden, ".github/workflows/ci.yml"), "F3: includeHidden=true reveals dot-dir contents");

  // (14) grep uses the SAME shared policy
  const grepTool = TOOLS.find((t) => t.spec.name === "grep");
  const g = await grepTool.run({ pattern: "secret-token" }, ctx);
  a3(g.output.includes(".gitignore"), "F3 grep: dot FILE .gitignore is searched (shared policy)");
  a3(!g.output.includes(".hidden/e.md"), "F3 grep: .hidden/ dir not descended (shared policy)");

  // ── (15) HIDING TRANSPARENCY: the swallowed-matches note ──
  // (a) visible matches exist but hidden matches were skipped → note appended
  r = await run("*.md");
  a3(has(r, "a.md") && r.join("\n").includes("(note: 1 matches in skipped hidden directories — use includeHidden:true)"),
    "note: *.md result carries the swallowed-hidden-matches note");
  // (b) EMPTY visible result that would have matched in a dot dir → note on the empty line
  const empty = await globTool.run({ pattern: "e.md" }, ctx);
  a3(/No files matched "e\.md" \(note: 1 matches in skipped hidden directories — use includeHidden:true\)/.test(String(empty.output)),
    "note: empty result names the skipped hidden matches + includeHidden:true");
  // (c) no hidden matches → NO note (clean results stay clean)
  const clean = await globTool.run({ pattern: "test_dir/*" }, ctx);
  a3(!String(clean.output).includes("(note:"), "note: no swallowed matches → no note line");
  // (d) includeHidden=true → note suppressed (nothing was skipped for the model)
  const revealed = await globTool.run({ pattern: "e.md", includeHidden: true }, ctx);
  a3(!String(revealed.output).includes("(note:") && String(revealed.output).includes(".hidden/e.md"),
    "note: includeHidden=true finds the match and omits the note");
  // (e) description mentions includeHidden (the model must learn the escape hatch)
  a3(globTool.spec.description.includes("includeHidden"), "desc: glob spec mentions includeHidden");

  console.log(f3 === 0 ? `GLOB F3 TESTS: ${p3} PASS / 0 FAIL` : `GLOB F3 TESTS: ${p3} PASS / ${f3} FAIL`);
  const totalFail = fail + f3;
  console.log(totalFail === 0 ? `\nGLOB TESTS: ALL GREEN (${pass + p3} assertions)` : `\nGLOB TESTS: ${totalFail} FAIL`);
  process.exit(totalFail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
