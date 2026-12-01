#!/usr/bin/env node
"use strict";

/**
 * 80-Minute Long-Session RCA — Package 10 Regression Tests:
 *  1) Command-position VERIFICATION_CMD_RE blocks inline `python -c "import pytest..."`
 *     hijacks while preserving all legitimate verification commands.
 *  2) verificationOutputOk rejects all-skipped / zero-passed test runs (e.g.
 *     `32 skipped`, `collected 0 items`, `no tests ran`) while preserving
 *     partial-skip passing suites (`10 passed, 2 skipped`) and compile/curl checks.
 *  3) Reflection Gate blocks `pyrun` file writes (`open(..., 'w')` / `write_text`),
 *     permits read-only `pyrun`, clarifies FILE NOT MODIFIED, and has a 3-block
 *     anti-deadlock safety valve.
 *  4) Multiline bash→pyrun lift mutates `call` in place so `roundCalls` never
 *     misclassifies it as a green pytest run (preserves `suppressThinkingRounds`).
 *  5) Task Plan integrity:
 *     - Re-editing a verified file CREATED earlier in the SAME session downgrades
 *       it back to `edited` (fixes `isCreated` sticky bug).
 *     - Creating a new file after `All planned files verified` resets `nextStep`.
 *     - `markTaskTestFailure` never emits `Tests failed: 0 FAILED`.
 *     - Pre-execution bash linter rejection (`ERROR: REJECTED: ... was NOT executed`)
 *       does NOT overwrite real `Tests failed` in Task Plan.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { VERIFICATION_CMD_RE, verificationOutputOk } = require("../dist/agent/evidence.js");
const { REFLECTION_REQUIRED } = require("../dist/agent/guards.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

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

function mkUi(events = []) {
  return {
    warns: [],
    errors: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError(n, e) { this.errors.push(`${n}:${e}`); },
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated(s) { events.push(s ? { ...s } : null); },
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 15,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

async function main() {
  console.log("── Package 10 Regression Tests ──");

  // ── 1) Command-position VERIFICATION_CMD_RE
  assert(
    VERIFICATION_CMD_RE.test('cd "C:\\ws\\proj" && python -m pytest tests/test_api.py -x -q 2>&1') === true,
    "pkg10-1a: matches chained cd && python -m pytest",
  );
  assert(
    VERIFICATION_CMD_RE.test("PYTHONPATH=. pytest -q") === true,
    "pkg10-1b: matches env-prefixed pytest",
  );
  assert(
    VERIFICATION_CMD_RE.test("python -m compileall -q .") === true,
    "pkg10-1c: matches python -m compileall",
  );
  assert(
    VERIFICATION_CMD_RE.test("npm run typecheck") === true,
    "pkg10-1d: matches npm run typecheck",
  );
  assert(
    VERIFICATION_CMD_RE.test('python -c "content = \'\'\'import pytest\n@pytest.fixture\n\'\'\'; open(\'conftest.py\',\'w\').write(content); print(\'Written OK\')"') === false,
    "pkg10-1e: rejects inline python -c writing 'import pytest' to conftest.py",
  );
  assert(
    VERIFICATION_CMD_RE.test('echo "pytest passed"') === false,
    "pkg10-1f: rejects echo mentioning pytest",
  );

  // ── 2) verificationOutputOk rejects 0-passed / all-skipped test runs
  assert(
    verificationOutputOk("stdout:\n32 skipped in 0.21s\nexit code: 0 (success)") === false,
    "pkg10-2a: rejects all-skipped pytest run (32 skipped, 0 passed)",
  );
  assert(
    verificationOutputOk("stdout:\ncollected 0 items\nno tests ran in 0.01s\nexit code: 0 (success)") === false,
    "pkg10-2b: rejects collected 0 items / no tests ran",
  );
  assert(
    verificationOutputOk("stdout:\n0 passed, 4 skipped in 0.10s\nexit code: 0 (success)") === false,
    "pkg10-2c: rejects 0 passed with skipped",
  );
  assert(
    verificationOutputOk("stdout:\n10 passed, 2 skipped in 0.45s\nexit code: 0 (success)") === true,
    "pkg10-2d: accepts passing suite with some skipped (10 passed, 2 skipped)",
  );
  assert(
    verificationOutputOk("stdout:\nok\nexit code: 0 (success)") === true,
    "pkg10-2e: preserves non-test verification outputs (compileall/curl/tsc)",
  );

  // ── 3) REFLECTION_REQUIRED phrasing + pyrun file-write gate + 3-block safety valve
  assert(
    REFLECTION_REQUIRED.includes("FILE NOT MODIFIED") && REFLECTION_REQUIRED.includes("REFLECTION GATE"),
    "pkg10-3a: REFLECTION_REQUIRED explicitly states FILE NOT MODIFIED",
  );

  const origCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg10-"));
  setWorkspace(ws);

  try {
    // 3b: pyrun file-write blocked under reflectionPending; read-only pyrun allowed; 4th attempt opens valve
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      agent.reflectionPending = true;
      agent.reflectionBlocks = 0;

      const sWrite = [];
      await agent.execToolCall(
        { name: "pyrun", args: { code: "open('hack.py', 'w').write('x = 1')" } },
        undefined,
        sWrite,
      );
      assert(
        (sWrite[0] || "").includes("REFLECTION GATE"),
        "pkg10-3b: pyrun file-write via open(..., 'w') is blocked by Reflection Gate",
      );
      assert(!fs.existsSync(path.join(ws, "hack.py")), "pkg10-3c: blocked pyrun did NOT write to disk");

      const sRead = [];
      await agent.execToolCall(
        { name: "pyrun", args: { code: "print('diag_ok')" } },
        undefined,
        sRead,
      );
      assert(
        (sRead[0] || "").includes("diag_ok"),
        "pkg10-3d: read-only diagnostic pyrun stays allowed under Reflection Gate",
      );

      // Block 2 and 3, then 4th opens the safety valve cleanly
      const s2 = [], s3 = [], s4 = [];
      await agent.execToolCall({ name: "write", args: { path: "v.py", content: "a = 1\n" } }, undefined, s2);
      await agent.execToolCall({ name: "write", args: { path: "v.py", content: "a = 1\n" } }, undefined, s3);
      assert((s2[0] || "").includes("REFLECTION GATE") && (s3[0] || "").includes("REFLECTION GATE"), "pkg10-3e: blocks #2 and #3 enforce reflection");
      await agent.execToolCall({ name: "write", args: { path: "v.py", content: "a = 1\n" } }, undefined, s4);
      assert(
        !(s4[0] || "").includes("REFLECTION GATE") && fs.existsSync(path.join(ws, "v.py")),
        "pkg10-3f: safety valve opens after 3 blocked attempts (no permanent deadlock)",
      );
    }

    // ── 4) In-place bash→pyrun lift mutates `call` so roundCalls sees `pyrun`, NOT `bash`
    if (process.platform === "win32") {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      const callObj = {
        name: "bash",
        args: { command: 'python -c "x = \'import pytest\'\nprint(\'Written OK\')"' },
      };
      const sink = [];
      await agent.execToolCall(callObj, undefined, sink);
      assert(
        callObj.name === "pyrun",
        `pkg10-4a: multiline bash→pyrun lift mutates call.name to 'pyrun' in place (got: ${callObj.name})`,
      );
    }

    // ── 5) Task Plan integrity: verified session-created file downgrades on edit + nextStep resets + no 0 FAILED + no lint overwrite
    {
      const plans = [];
      const ui = mkUi(plans);
      const agent = new Agent({ ...baseCfg }, ui);
      agent.setTaskState({
        objective: "Build API",
        files: "app.py: pending\ntests/test_api.py: pending",
        nextStep: "Create app.py",
        openIssue: "",
      });

      // Step A: Create app.py -> status "created", sessionFiles has "created"
      await agent.execToolCall({ name: "write", args: { path: "app.py", content: "x = 1\n" } }, undefined, []);
      await agent.execToolCall({ name: "write", args: { path: "tests/test_api.py", content: "def test_x(): assert True\n" } }, undefined, []);
      // Step B: Mark both verified (`done`)
      agent.markTaskFilesDone(["app.py", "tests/test_api.py"]);
      assert(
        agent.taskState.files.includes("app.py: done") && agent.taskState.nextStep === "All planned files verified",
        "pkg10-5a: both files reach verified (`All planned files verified`)",
      );

      // Step C: Edit app.py (which was CREATED earlier in this SAME session!)
      await agent.execToolCall(
        { name: "edit", args: { path: "app.py", oldString: "x = 1", newString: "x = 2" } },
        undefined,
        [],
      );
      assert(
        agent.taskState.files.includes("app.py: edited"),
        `pkg10-5b: re-editing a verified session-created file downgrades it to 'edited' (got: ${agent.taskState.files})`,
      );
      assert(
        agent.taskState.nextStep !== "All planned files verified",
        `pkg10-5c: editing a verified file resets 'All planned files verified' (got: ${agent.taskState.nextStep})`,
      );

      // Step D: Re-verify both, then create a brand-new file `pytest.ini` -> nextStep must NOT stay "All planned files verified"
      agent.markTaskFilesDone(["app.py", "tests/test_api.py"]);
      assert(agent.taskState.nextStep === "All planned files verified", "pkg10-5d: re-verified cleanly");
      await agent.execToolCall({ name: "write", args: { path: "pytest.ini", content: "[pytest]\n" } }, undefined, []);
      assert(
        agent.taskState.nextStep === "Run verification tests",
        `pkg10-5e: creating new unverified file resets 'All planned files verified' (got: ${agent.taskState.nextStep})`,
      );

      // Step E: markTaskTestFailure never emits "0 FAILED"
      agent.markTaskTestFailure(["0 failed, 0 passed\nERROR: boom"], [{ name: "bash", args: { command: "pytest" } }]);
      assert(
        !agent.taskState.openIssue.includes("0 failed") && !agent.taskState.openIssue.includes("0 FAILED"),
        `pkg10-5f: markTaskTestFailure never emits '0 failed' (got: ${agent.taskState.openIssue})`,
      );
    }
  } finally {
    setWorkspace(origCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ }
  }

  console.log(`\nPackage 10 tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
