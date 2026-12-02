/* Package 18 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for `markTaskTestFailure` regex matching HTTP status codes
 * across newlines (`assert resp.status_code == 201\nFAILED ...` -> "Tests failed: 201 FAILED"
 * and `400\nFAILED` -> "Tests failed: 400 FAILED" in BookVault v4 at 481.8s & 932.9s).
 *
 * Tests:
 *  1. HTTP 201 before `FAILED` + real pytest summary `=== 1 failed, 4 passed in 0.65s ===`
 *     MUST extract `Tests failed: 1 failed, 4 passed` (NEVER `201 FAILED`).
 *  2. HTTP 400 before `FAILED` with NO summary line (e.g. truncated output) MUST NOT
 *     extract `400 FAILED` (falls back to AssertionError / Verification failed).
 *  3. Real pytest summary `=== 3 failed in 0.22s ===` extracts `Tests failed: 3 failed`.
 *  4. HTTP 500 before `ERROR` + real pytest summary `=== 1 error in 0.12s ===`
 *     extracts `Tests failed: 1 error` (NEVER `500 ERROR`).
 *  5. Regressions: `=== 1 failed in 0.10s ===`, unittest `FAILED (failures=2)`, and
 *     `Failed: 2` still extract cleanly.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
const assert = (cond, msg) => {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
};

function mkUi() {
  return {
    warns: [],
    statuses: [],
    errors: [],
    assistantStreamStart() {
      return { onDelta() {}, end() {} };
    },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    warn() {},
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 8,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

function runFailureCase(pytestOutput) {
  const ui = mkUi();
  const agent = new Agent(baseCfg, ui);
  agent.setTaskState({
    objective: "Verify tests",
    files: "tests/test_books.py: created",
    nextStep: "Run pytest",
    openIssue: "",
  });
  agent.markTaskTestFailure(
    [pytestOutput],
    [{ id: "b1", name: "bash", args: { command: "pytest tests/test_books.py -v" } }],
  );
  return agent.getTaskState();
}

(() => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg18b-"));
  setWorkspace(ws);

  try {
    /* ── 1) HTTP 201 before FAILED + real pytest summary ── */
    {
      const out = [
        ">       assert resp.status_code == 201",
        "FAILED tests/test_books.py::test_create_book - AssertionError: assert 500 == 201",
        "=================== 1 failed, 4 passed in 0.65s ====================",
        "exit code: 1 (FAILED)",
      ].join("\n");
      const st = runFailureCase(out);
      assert(
        st.openIssue === "Tests failed: 1 failed, 4 passed",
        `HTTP 201 before FAILED extracts real summary 'Tests failed: 1 failed, 4 passed' (got=${JSON.stringify(st.openIssue)})`,
      );
    }

    /* ── 2) HTTP 400 before FAILED without summary line (e.g. head-truncated output) ── */
    {
      const out = [
        ">       assert resp.status_code == 400",
        "FAILED tests/test_books.py::test_over_borrow - AssertionError: assert 200 == 400",
        "exit code: 1 (FAILED)",
      ].join("\n");
      const st = runFailureCase(out);
      assert(
        !/400\s+FAILED/i.test(st.openIssue) && st.openIssue.includes("AssertionError"),
        `HTTP 400 before FAILED never reports '400 FAILED'; falls back to AssertionError (got=${JSON.stringify(st.openIssue)})`,
      );
    }

    /* ── 3) Summary line `=== 3 failed in 0.22s ===` ── */
    {
      const out = [
        "status = 404",
        "FAILED tests/test_a.py::test_one",
        "=================== 3 failed in 0.22s ===================",
        "exit code: 1 (FAILED)",
      ].join("\n");
      const st = runFailureCase(out);
      assert(
        st.openIssue === "Tests failed: 3 failed",
        `pytest summary '=== 3 failed in 0.22s ===' extracts 'Tests failed: 3 failed' (got=${JSON.stringify(st.openIssue)})`,
      );
    }

    /* ── 4) HTTP 500 before ERROR + real pytest error summary ── */
    {
      const out = [
        ">       assert resp.status_code == 500",
        "ERROR collecting tests/test_books.py",
        "=================== 1 error in 0.12s ====================",
        "exit code: 2 (FAILED)",
      ].join("\n");
      const st = runFailureCase(out);
      assert(
        st.openIssue === "Tests failed: 1 error",
        `HTTP 500 before ERROR extracts real 'Tests failed: 1 error' (got=${JSON.stringify(st.openIssue)})`,
      );
    }

    /* ── 5) Regressions: standard 1 failed, unittest FAILED (failures=2), and Failed: 2 ── */
    {
      const st1 = runFailureCase("=== 1 failed in 0.10s ===\nexit code: 1");
      assert(
        st1.openIssue === "Tests failed: 1 failed",
        `regression: '=== 1 failed in 0.10s ===' -> 'Tests failed: 1 failed' (got=${JSON.stringify(st1.openIssue)})`,
      );

      const st2 = runFailureCase("Ran 5 tests in 0.04s\n\nFAILED (failures=2)\nexit code: 1");
      assert(
        st2.openIssue === "Tests failed: FAILED (failures=2)",
        `regression: unittest 'FAILED (failures=2)' preserved (got=${JSON.stringify(st2.openIssue)})`,
      );

      const st3 = runFailureCase("Tests: 2 passed, Failed: 2\nexit code: 1");
      assert(
        st3.openIssue === "Tests failed: Failed: 2",
        `regression: 'Failed: 2' preserved (got=${JSON.stringify(st3.openIssue)})`,
      );
    }
  } finally {
    setWorkspace(prev);
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg18b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
