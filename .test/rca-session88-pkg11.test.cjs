#!/usr/bin/env node
"use strict";

/**
 * 80-Minute Long-Session RCA — Package 11 Regression Tests:
 *  1) Wire-time context hygiene (`compressOldContextBloat`):
 *     - Superseded `read` deduplication (same path+offset+limit only)
 *     - Unique/non-superseded reads & different offset slices stay intact
 *     - Old oversized `pyrun` code (>2KB) compressed outside recent tail
 *     - Old oversized `bash` outputs (>2.5KB, older than 10 msgs) compressed
 *       while preserving head + tail + exit code
 *     - Original `history` is NEVER mutated
 *  2) `buildBashOutputPreview` strips leading `PytestDeprecationWarning`
 *     boilerplate so real failure lines surface in previews & Evidence Card.
 *  3) Folder-only `plan` hint + generic setup `Current step` auto-advance.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { compressOldContextBloat } = require("../dist/agent/round-context.js");
const { buildBashOutputPreview } = require("../dist/agent/evidence.js");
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

function mkUi() {
  return {
    warns: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated() {},
  };
}

async function main() {
  console.log("── Package 11 Regression Tests ──");

  // ── 1) compressOldContextBloat
  {
    const bigRead = "1: from fastapi import APIRouter\n" + "x = 1234567890\n".repeat(80); // ~1.2KB
    const bigPyrun = "content = '''\n" + "line = 1234567890\n".repeat(160) + "'''\n"; // ~2.7KB
    const bigBashOut = "<mresult tool=\"bash\">\nstdout:\n" + "PASSED test_row\n".repeat(250) + "1 failed, 14 passed\nexit code: 1 (FAILED)\n</mresult>";

    const hist = [
      { role: "system", content: "SYS" },
      { role: "user", content: "Build API" },
      // [2,3] Older read of projects.py (WILL be superseded by [14,15])
      { role: "assistant", content: "r1", toolCalls: [{ id: "r1", name: "read", args: { path: "routers/projects.py" } }] },
      { role: "tool", tool_call_id: "r1", content: bigRead },
      // [4,5] Old big bash output (older than last 10 msgs — must compress head+tail)
      { role: "assistant", content: "b1", toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m pytest" } }] },
      { role: "tool", tool_call_id: "b1", content: bigBashOut },
      // [6,7] Unique read of models.py (NEVER superseded — must stay intact)
      { role: "assistant", content: "r2", toolCalls: [{ id: "r2", name: "read", args: { path: "models.py" } }] },
      { role: "tool", tool_call_id: "r2", content: bigRead },
      // [8,9] Different offset window of projects.py (distinct key — must stay intact)
      { role: "assistant", content: "r3", toolCalls: [{ id: "r3", name: "read", args: { path: "routers/projects.py", offset: 50, limit: 50 } }] },
      { role: "tool", tool_call_id: "r3", content: bigRead },
      // [10,11] Old big pyrun script (>2KB, outside last 6 msgs — must compress code)
      { role: "assistant", content: "p1", toolCalls: [{ id: "p1", name: "pyrun", args: { code: bigPyrun } }] },
      { role: "tool", tool_call_id: "p1", content: "stdout:\nWritten OK\nexit code: 0 (success)" },
      // [12,13] Filler recent round
      { role: "assistant", content: "b2", toolCalls: [{ id: "b2", name: "bash", args: { command: "python -m pytest -x" } }] },
      { role: "tool", tool_call_id: "b2", content: bigBashOut },
      // [14,15] Latest read of projects.py (in recent tail — must stay verbatim!)
      { role: "assistant", content: "r4", toolCalls: [{ id: "r4", name: "read", args: { path: "routers/projects.py" } }] },
      { role: "tool", tool_call_id: "r4", content: bigRead },
      // [16,17] Latest pyrun (in recent tail — must stay verbatim!)
      { role: "assistant", content: "p2", toolCalls: [{ id: "p2", name: "pyrun", args: { code: bigPyrun } }] },
      { role: "tool", tool_call_id: "p2", content: "stdout:\nok\nexit code: 0 (success)" },
    ];

    const origSnap = JSON.stringify(hist);
    const projected = compressOldContextBloat(hist);

    assert(JSON.stringify(hist) === origSnap, "pkg11-1a: original history is NEVER mutated");
    assert(
      projected[3].content.includes("[superseded read of routers/projects.py") && projected[3].content.length < 200,
      `pkg11-1b: older duplicate read compressed cleanly (len=${projected[3].content.length})`,
    );
    assert(
      projected[7].content === bigRead,
      "pkg11-1c: unique read (models.py) is NEVER compressed",
    );
    assert(
      projected[9].content === bigRead,
      "pkg11-1d: read with different offset/limit slice is NEVER treated as duplicate",
    );
    assert(
      projected[5].content.length < bigBashOut.length / 2 && projected[5].content.includes("1 failed, 14 passed") && projected[5].content.includes("omitted from older command output"),
      `pkg11-1e: old >2.5KB bash output compressed while keeping tail summary (len=${projected[5].content.length})`,
    );
    assert(
      projected[10].toolCalls[0].args.code.includes("older pyrun script") && projected[10].toolCalls[0].args.code.length < 150,
      "pkg11-1f: old >2KB pyrun script payload compressed",
    );
    assert(
      projected[13].content === bigBashOut,
      "pkg11-1g: recent bash output (within last 10 msgs) stays verbatim",
    );
    assert(
      projected[15].content === bigRead,
      "pkg11-1h: latest read of projects.py stays verbatim",
    );
    assert(
      projected[16].toolCalls[0].args.code === bigPyrun,
      "pkg11-1i: latest pyrun script in recent tail stays verbatim",
    );
  }

  // ── 2) buildBashOutputPreview strips PytestDeprecationWarning boilerplate
  {
    const noisyPytest =
      "stdout:\n" +
      "C:\\Python312\\Lib\\site-packages\\pytest_asyncio\\plugin.py:208: PytestDeprecationWarning: The configuration option \"asyncio_default_fixture_loop_scope\" is unset.\n" +
      "The event loop scope for asynchronous fixtures will default to the fixture caching scope. Future versions of pytest-asyncio will default the loop scope for asynchronous fixtures to function scope.\n" +
      "  warnings.warn(PytestDeprecationWarning(_DEFAULT_FIXTURE_LOOP_SCOPE_UNSET))\n" +
      "============== FAILURES ==============\n" +
      "______ TestTasks.test_user_cannot_create_task ______\n" +
      "E   IndexError: list index out of range\n" +
      "detail line ".repeat(60) + "\n" +
      "FAILED tests/test_api.py::TestTasks::test_user_cannot_create_task\n" +
      "1 failed, 18 passed, 26 warnings in 7.72s\n" +
      "exit code: 1 (FAILED)";

    const preview = buildBashOutputPreview(noisyPytest);
    assert(
      !preview.startsWith("stdout:\nC:\\Python312") && preview.includes("IndexError: list index out of range"),
      `pkg11-2a: buildBashOutputPreview skips PytestDeprecationWarning and surfaces real failure (head=${preview.slice(0, 90).replace(/\n/g, " ")})`,
    );
    assert(
      preview.includes("1 failed, 18 passed") && preview.includes("exit code: 1 (FAILED)"),
      "pkg11-2b: buildBashOutputPreview still keeps tail test summary & exit code",
    );
  }

  // ── 3) Folder-only plan hint + generic setup Current step auto-advance
  const origCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg11-"));
  setWorkspace(ws);
  try {
    const ui = mkUi();
    const agent = new Agent(
      {
        model: "Qwen3.6-35B-A3B",
        baseURL: "http://127.0.0.1:8080/v1",
        apiKey: "",
        maxIterations: 15,
        nativeTools: true,
        permissions: { bash: "allow", write: "allow", edit: "allow" },
      },
      ui,
    );

    const sFolder = [];
    await agent.execToolCall(
      {
        name: "plan",
        args: {
          objective: "Build full-stack app",
          files: "team_tracker_final/: pending",
          next_step: "Explore workspace, create project structure, and start writing backend files",
        },
      },
      undefined,
      sFolder,
    );
    assert(
      (sFolder[0] || "").includes("Tip: list concrete planned file paths"),
      "pkg11-3a: folder-only plan emits concise concrete-files tip",
    );

    // Creating 2 backend files auto-advances generic "Explore workspace..." step!
    await agent.execToolCall({ name: "write", args: { path: "team_tracker_final/config.py", content: "A = 1\n" } }, undefined, []);
    await agent.execToolCall({ name: "write", args: { path: "team_tracker_final/models.py", content: "B = 2\n" } }, undefined, []);
    assert(
      agent.taskState.nextStep === "Building project (2 files created)",
      `pkg11-3b: generic setup nextStep auto-advances after creating files (got: ${agent.taskState.nextStep})`,
    );

    // Once a test file is created, nextStep advances to "Run verification tests"
    await agent.execToolCall({ name: "write", args: { path: "team_tracker_final/tests/test_api.py", content: "def test_ok(): assert True\n" } }, undefined, []);
    assert(
      agent.taskState.nextStep === "Run verification tests",
      `pkg11-3c: adding test file auto-advances nextStep to 'Run verification tests' (got: ${agent.taskState.nextStep})`,
    );

    // Concrete file plan does NOT show the folder-only tip
    const sConcrete = [];
    await agent.execToolCall(
      {
        name: "plan",
        args: {
          objective: "Build app",
          files: "team_tracker_final/main.py: pending",
          next_step: "Create main.py",
        },
      },
      undefined,
      sConcrete,
    );
    assert(
      sConcrete[0] === "task state updated (objective and next step recorded).",
      `pkg11-3d: concrete plan returns clean confirmation without folder tip (got: ${sConcrete[0]})`,
    );
  } finally {
    setWorkspace(origCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ }
  }

  console.log(`\nPackage 11 tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
