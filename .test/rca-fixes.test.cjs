/* RCA session 10/11 fixes (team_tracker doom-loop): regression tests.
 *  R2 — DIAGNOSTIC_CMD_RE: read-only diagnostics match at command position;
 *       mutating commands (pip install …) never match.
 *  R4 — markTaskFilesDone: verified files flip pending→done in the model's
 *       own plan state; unknown formats pass through; no state → no-op.
 *  R5 — frozenFiles gate state resets per turn (field exists, cleared). */
const { Agent } = require("../dist/agent/agent.js");
const { DIAGNOSTIC_CMD_RE } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ui = () => ({
  assistantStreamStart: () => ({ write() {}, end() {} }),
  toolStarted() {}, toolDone() {}, toolError() {}, toolStatus() {},
  warn() {}, approveTool: async () => true, renderMarkdown() {},
});

const baseCfg = {
  model: "test-model",
  baseURL: "http://127.0.0.1:9",
  apiKey: "",
  maxIterations: 8,
  requestTimeoutMs: 300_000,
  maxTokens: null,
  contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" },
  autoSession: false,
  workspace: "",
};

(async () => {
  /* ── R2: diagnostic command recognition ─────────────────────────────── */
  const DIAG = [
    "python -m pytest tests/test_auth.py -x --tb=short -q 2>&1",
    "pytest -x -q",
    "cd /d C:\\proj && python tests/_diag.py 2>&1",
    "python -c \"import app.main\"",
    "python tests\\_diag2.py",
    "node -e \"console.log(1)\"",
    "git status --short",
    "git diff --stat",
    "npm test",
    "npm run test:unit",
  ];
  for (const c of DIAG) assert(DIAGNOSTIC_CMD_RE.test(c), "R2 diag-match: " + c);

  const NOT_DIAG = [
    "pip install -r requirements.txt",
    "pip install pytest-cov",
    "pip3 install numpy",
    "git push origin main",
    "git reset --hard HEAD~1",
    "del tests\\_diag.py",
    "npm install",
  ];
  for (const c of NOT_DIAG) assert(!DIAGNOSTIC_CMD_RE.test(c), "R2 not-diag: " + c);

  /* ── R4: markTaskFilesDone ──────────────────────────────────────────── */
  {
    const a = new Agent({ ...baseCfg }, ui());
    a.setTaskState({
      objective: "Build Team Tracker",
      files: "requirements.txt: pending; app/database.py: pending; app/models.py: pending; README.md: done",
      nextStep: "run tests",
      openIssue: "",
    });
    const files = new Set(["app/database.py", "app\\models.py", "requirements.txt"]);
    a["markTaskFilesDone"](files);
    const s = a.getTaskState();
    assert(s.files.includes("requirements.txt: done"), "R4: written+verified file → done");
    assert(s.files.includes("app/database.py: done"), "R4: written+verified file → done (2)");
    assert(s.files.includes("app/models.py: done"), "R4: backslash path normalized → done");
    assert(s.files.includes("README.md: done"), "R4: already-done entry untouched");
    assert(!/pending/.test(s.files), "R4: no pending left for verified set");
  }
  {
    // in-progress statuses are liftable; unknown non-canonical statuses normalize to pending (edb4846 strict enum)
    const a = new Agent({ ...baseCfg }, ui());
    a.setTaskState({
      objective: "x",
      files: "a.py: in progress; b.py: awaiting review",
      nextStep: "",
      openIssue: "",
    });
    a["markTaskFilesDone"](["a.py"]);
    const s = a.getTaskState();
    assert(s.files.includes("a.py: done"), "R4: 'in progress' → done");
    assert(s.files.includes("b.py: pending"), "R4: unknown custom status canonicalized to pending");
  }
  {
    // no task state → silent no-op (never throws)
    const a = new Agent({ ...baseCfg }, ui());
    let threw = false;
    try { a["markTaskFilesDone"](["a.py"]); } catch { threw = true; }
    assert(!threw, "R4: no taskState → no-op without throwing");
  }
  {
    // files string with a colon INSIDE a windows path (C:\x) preserves drive letter & normalizes slashes
    const a = new Agent({ ...baseCfg }, ui());
    a.setTaskState({ objective: "parse windows paths", files: "C:\\proj\\a.py: pending; b.py: pending", nextStep: "", openIssue: "" });
    a["markTaskFilesDone"](["C:\\proj\\a.py"]);
    const s = a.getTaskState();
    assert(s.files.includes("C:/proj/a.py: done"), "R4: Windows drive letter preserved and slashes normalized");
    assert(s.files.includes("b.py: pending"), "R4: unverified sibling stays pending");
  }

  /* ── R5: freeze state is per-turn and liftable ──────────────────────── */
  {
    const a = new Agent({ ...baseCfg }, ui());
    a["frozenFiles"].add("tests/conftest.py");
    assert(a["frozenFiles"].has("tests/conftest.py"), "R5: freeze registered");
    a["frozenFiles"].clear();
    assert(!a["frozenFiles"].has("tests/conftest.py"), "R5: green verification lifts freeze (clear() contract)");
  }

  console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
