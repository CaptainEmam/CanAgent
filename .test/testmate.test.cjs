/* B1+B2+B3 — TestMate (framework detection, targeted mapping), and the
 * learnings block builder. Pure logic only — the run_tests tool executes
 * through the real bash machinery (covered by bashfx/abort regressions). */
const {
  detectTestFramework, relatedTestCandidates, pickRelatedTests,
} = require("../dist/testmate.js");
const { buildLearningsContent } = require("../dist/learnings.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const probe = (files, pkg = null) => ({
  exists: (rel) => files.includes(rel.replace(/\\/g, "/")),
  packageJson: pkg,
});

(async () => {
  // (a) pytest detection — priority markers + the cmd.exe-safe command
  const py = detectTestFramework("C:\\p", probe(["pytest.ini"]));
  assert(py && py.id === "pytest" && py.fullCommand === "python -m pytest -q", "testmate: pytest.ini → python -m pytest -q");
  const py2 = detectTestFramework("C:\\p", probe(["tests/conftest.py"]));
  assert(py2 && py2.id === "pytest", "testmate: tests/conftest.py → pytest");
  const py3 = detectTestFramework("C:\\p", probe(["pyproject.toml", "tests"]));
  assert(py3 && py3.id === "pytest", "testmate: pyproject+tests layout → pytest");
  assert(py.targetCommand(["tests/test_api.py"]).includes('"tests/test_api.py"'), "testmate: targeted pytest quotes the file");
  const rt = detectTestFramework("C:\\p", probe(["pyproject.toml", "tests", "tests/runtests.py"]));
  assert(rt && rt.id === "python-runtests" && rt.fullCommand === "python tests/runtests.py --parallel 1", "testmate: tests/runtests.py → python-runtests");
  assert(rt.targetCommand(["tests/admin_checks/tests.py"]) === 'python tests/runtests.py --parallel 1 "admin_checks.tests"', "testmate: targeted python-runtests uses dotted label");

  // (b) JS runners — devDependency beats generic script; npm test fallback
  const vitest = detectTestFramework("C:\\p", probe(["package.json"], { scripts: { test: "vitest" }, devDependencies: { vitest: "^2" } }));
  assert(vitest && vitest.id === "vitest" && vitest.fullCommand === "npx vitest run", "testmate: vitest dep → npx vitest run");
  const jest = detectTestFramework("C:\\p", probe(["package.json"], { scripts: { test: "jest" }, devDependencies: { jest: "^29" } }));
  assert(jest && jest.id === "jest", "testmate: jest dep → jest");
  const npm = detectTestFramework("C:\\p", probe(["package.json"], { scripts: { test: "mocha --spec ./test" } }));
  assert(npm && npm.id === "npm-script" && npm.fullCommand === "npm test", "testmate: plain test script → npm test");

  // (c) go / cargo / none
  const go = detectTestFramework("C:\\p", probe(["go.mod"]));
  assert(go && go.id === "go" && go.fullCommand === "go test ./...", "testmate: go.mod → go test ./...");
  const cargo = detectTestFramework("C:\\p", probe(["Cargo.toml"]));
  assert(cargo && cargo.id === "cargo", "testmate: Cargo.toml → cargo test");
  assert(detectTestFramework("C:\\p", probe([])) === null, "testmate: no markers → null (honest, no guessing)");

  // (d) related-test mapping — python + js conventions, dedup, existence filter
  const cands = relatedTestCandidates("src/auth.py");
  assert(cands.includes("tests/test_auth.py") && cands.includes("test_auth.py"), "testmate: python candidates include tests/test_auth.py + sibling");
  const js = relatedTestCandidates("src/auth.js");
  assert(js.includes("src/auth.test.js") && js.includes("__tests__/auth.test.js"), "testmate: js candidates include .test and __tests__ layouts");
  const picked = pickRelatedTests("src/auth.py", "C:\\p", (abs) => abs.endsWith("tests\\test_auth.py") || abs.endsWith("tests/test_auth.py"));
  assert(picked.length === 1 && picked[0] === "tests/test_auth.py", "testmate: existence filter keeps only real test files");

  // (e) learnings — fresh block, idempotence, cap, multiline collapse
  const hint1 = "SQLite locked → close other connections or add timeout=30 to connect() (PRAGMA busy_timeout)";
  const b1 = buildLearningsContent(null, [hint1], "2026-11-02");
  assert(b1 && b1.includes("<!-- canagent:learnings") && b1.includes("- " + hint1 + " (learned 2026-11-02)"), "learnings: fresh block with the hint line");
  const b2 = buildLearningsContent(b1, [hint1], "2026-11-03");
  assert(b2 === null, "learnings: idempotent — same hint is NOT re-added");
  const b3 = buildLearningsContent(b1, ["bcrypt 5 breaks passlib — pin bcrypt=4.0.1 (live Can_project fix)", "aiosqlite non-daemon thread hangs exit — dispose engine + os._exit"], "2026-11-02");
  assert(b3 && b3.includes("bcrypt 5 breaks passlib") && b3.includes("SQLite locked"), "learnings: new hints merge, old ones kept");
  const short = buildLearningsContent(null, ["too short"], "2026-11-02");
  assert(short === null, "learnings: sub-15-char noise ignored");
  const multiline = buildLearningsContent(null, ["line one\nline two\nline three of a long traceback hint"], "2026-11-02");
  assert(multiline && !multiline.split("\n").some((l) => l.startsWith("- line one") && l.includes("\n")), "learnings: multiline hints collapse to one line");
  let many = buildLearningsContent(null, Array.from({ length: 40 }, (_, i) => `hint number ${i} with enough length to qualify as knowledge`), "2026-11-02");
  const lineCount = many.split("\n").filter((l) => l.trim().startsWith("- ")).length;
  assert(lineCount === 25, "learnings: capped at the newest 25 lines");

  console.log(`\ntestmate: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
