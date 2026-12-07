/* Session 88 Deep RCA Package 24 — 5 Production Harness Fixes:
 *   1) Fix #1: browser_type supports text:"" and clear:true to clear inputs
 *      (still rejecting missing text/clear/file_path).
 *   2) Fix #2: verificationOutputOk() does NOT falsely fail on "0 failed" /
 *      "failed: 0" / "0 failures", while still rejecting non-zero failures.
 *   3) Fix #3: plan tool preserves already-done untouched files across turns
 *      (still downgrading files edited without re-verification); live UI E2E
 *      passing and standalone `python test_verify.py` promote prior-turn
 *      project files cleanly (never auto-promoting unrun other test files).
 *   4) Fix #4: clean browser_snapshot ([DOM HEALTH] OK) / browser_assert
 *      (ASSERT PASS) resets the failure streak when no tests are red.
 *   5) Fix #5: lintForegroundServerCommand rejects bare foreground blocking
 *      servers (python -m http.server, uvicorn, flask run, vite, npm run dev)
 *      as non-failure refusals while allowing start /b, &, --help, vite build. */
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { verificationOutputOk, isNonFailureRefusal } = require("../dist/agent/evidence.js");
const { lintForegroundServerCommand } = require("../dist/tools/index.js");
const { Agent } = require("../dist/agent/agent.js");
const { makeBrowserTools } = require("../dist/plugins/browser/tools.js");
const { DEFAULTS } = require("../dist/config.js");
const { getCwd, setWorkspace } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
function check(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
}

function mkUi(warns = []) {
  return {
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    warn(m) { warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

(async () => {
  /* ── Fix #2: verificationOutputOk zero-failure scrubbing ── */
  check(
    verificationOutputOk("Running 33 tests...\nResults: 33 passed, 0 failed, 33 total\nAll tests passed!\nexit code: 0 (success)") === true,
    "Fix #2: '33 passed, 0 failed' + exit 0 → PASS",
  );
  check(
    verificationOutputOk("Tests: failed: 0, passed: 12\nexit code: 0 (success)") === true,
    "Fix #2: 'failed: 0, passed: 12' + exit 0 → PASS",
  );
  check(
    verificationOutputOk("0 tests failed, 0 failures, 10 passed\nexit code: 0 (success)") === true,
    "Fix #2: '0 tests failed, 0 failures' + exit 0 → PASS",
  );
  check(
    verificationOutputOk("Results: 31 passed, 2 failed, 33 total\nexit code: 0 (success)") === false,
    "Fix #2: '2 failed' still rejected even with exit 0",
  );
  check(
    verificationOutputOk("FAILED tests/test_app.py::test_books\nexit code: 0 (success)") === false,
    "Fix #2: 'FAILED tests/...' still rejected",
  );
  check(
    verificationOutputOk("Build failed unexpectedly\nexit code: 0 (success)") === false,
    "Fix #2: 'Build failed' still rejected",
  );
  check(
    verificationOutputOk("=== FAILURES ===\nexit code: 0 (success)") === false,
    "Fix #2: '=== FAILURES ===' banner still rejected",
  );

  /* ── Fix #5: lintForegroundServerCommand ── */
  for (const bad of [
    "python -m http.server 8123",
    "cd /d C:\\proj && python -m http.server 8123 2>&1",
    "uvicorn app.main:app --port 8000",
    "flask run --port 5000",
    "npm run dev",
    "npx vite",
    "next dev",
  ]) {
    const res = lintForegroundServerCommand(bad);
    check(
      typeof res === "string" && res.startsWith("ERROR: REJECTED:") && isNonFailureRefusal(res),
      `Fix #5: rejects bare foreground server (${bad}) as non-failure refusal`,
    );
  }
  for (const good of [
    "cd /d C:\\proj && start /b python -m http.server 8123",
    'start "" /B cmd /c "python -m http.server 8123 > .run.log 2>&1 < NUL"',
    "python -m http.server 8123 > /dev/null 2>&1 &",
    "python -m http.server --help",
    "npx vite build",
    "npm run test",
    "python -m pytest -v",
  ]) {
    check(
      lintForegroundServerCommand(good) === null,
      `Fix #5: allows legitimate/backgrounded command (${good})`,
    );
  }

  /* ── Fix #3a: plan preserves already-done untouched files across turns ── */
  const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), "ca-pkg24-plan-"));
  const prevCwd = getCwd();
  setWorkspace(tmp1);
  try {
    for (const f of ["books-data.js", "index.html", "style.css", "app.js"]) {
      fs.writeFileSync(path.join(tmp1, f), "// ok\n", "utf8");
    }
    const a1 = new Agent({ ...DEFAULTS, plugins: { enabled: false } }, mkUi());
    // Simulate files created in Turn 2 and already verified `done` in Task Plan
    for (const f of ["books-data.js", "index.html", "style.css", "app.js"]) {
      a1.sessionFiles.set(path.join(tmp1, f).replace(/\\/g, "/"), "created");
    }
    a1.setTaskState({
      objective: "Build books library",
      files: "books-data.js: done\nindex.html: done\nstyle.css: done\napp.js: done",
      nextStep: "All planned files verified",
      openIssue: "",
    });
    // Now simulate Turn 3 where verifiedFiles is empty, and model calls `plan` with `verified`
    a1.verifiedFiles.clear();
    const out1 = [];
    await a1.execToolCall(
      {
        id: "p1",
        name: "plan",
        args: {
          objective: "Build books library",
          files: "books-data.js: verified\nindex.html: verified\nstyle.css: verified\napp.js: verified",
          next_step: "Deliver final summary",
        },
      },
      0,
      out1,
      true,
    );
    const ts1 = a1.getTaskState();
    check(
      !out1[0].includes("kept unverified") &&
        ts1.files.includes("books-data.js: done") &&
        ts1.files.includes("style.css: done") &&
        ts1.files.includes("app.js: done"),
      `Fix #3a: plan preserves already-done untouched files across turns (out=${out1[0].slice(0, 80)}, files=${JSON.stringify(ts1.files)})`,
    );

    // Now edit app.js without re-verifying -> plan MUST downgrade app.js to edited while keeping others done
    a1.updateTaskFileStatuses([path.join(tmp1, "app.js")], "edited");
    const out2 = [];
    await a1.execToolCall(
      {
        id: "p2",
        name: "plan",
        args: {
          objective: "Build books library",
          files: "books-data.js: verified\nindex.html: verified\nstyle.css: verified\napp.js: verified",
          next_step: "Run verification",
        },
      },
      0,
      out2,
      true,
    );
    const ts2 = a1.getTaskState();
    check(
      out2[0].includes("app.js (kept ") &&
        ts2.files.includes("books-data.js: done") &&
        (ts2.files.includes("app.js: edited") || ts2.files.includes("app.js: created")),
      `Fix #3a: edited file without re-verification STILL honestly downgraded (out=${out2[0].slice(0, 140)})`,
    );
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(tmp1, { recursive: true, force: true });
  }

  /* ── Fix #3c: standalone `python test_verify.py` (33 passed, 0 failed) promotes prior-turn files ── */
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "ca-pkg24-testpy-"));
  setWorkspace(tmp2);
  try {
    fs.writeFileSync(path.join(tmp2, "books-data.js"), "const books = [];\n", "utf8");
    fs.writeFileSync(path.join(tmp2, "style.css"), "body {}\n", "utf8");
    fs.writeFileSync(path.join(tmp2, "app.js"), "console.log('ok');\n", "utf8");
    fs.writeFileSync(
      path.join(tmp2, "test_verify.py"),
      'print("Running 33 tests...")\nprint("Results: 33 passed, 0 failed, 33 total")\nprint("All tests passed!")\n',
      "utf8",
    );
    fs.writeFileSync(path.join(tmp2, "test_other.py"), "assert True\n", "utf8");
    const warns = [];
    const a2 = new Agent({ ...DEFAULTS, nativeTools: true, plugins: { enabled: false } }, mkUi(warns));
    a2.setTaskState({
      objective: "Build library",
      files: "books-data.js: created\nstyle.css: created\napp.js: created\ntest_verify.py: created\ntest_other.py: created",
      nextStep: "Run tests",
      openIssue: "",
    });
    let callN = 0;
    a2.provider = {
      suppressThinkingForNextRequest() {},
      setTemperatureForNextRequest() {},
      requireToolChoiceForNextRequest() {},
      resetOneShots() {},
      async listModels() { return ["mock"]; },
      async chatToolsStream() {
        callN++;
        if (callN === 1) {
          return {
            content: "",
            toolCalls: [{ id: "b1", name: "bash", args: { command: "python test_verify.py" } }],
            finishReason: "tool_calls",
          };
        }
        return {
          content: "## Summary\nAll 33 tests passed in test_verify.py.",
          toolCalls: [],
          finishReason: "stop",
        };
      },
    };
    await a2.run("Run test_verify.py");
    const ts = a2.getTaskState();
    check(
      ts.files.includes("books-data.js: done") &&
        ts.files.includes("style.css: done") &&
        ts.files.includes("app.js: done") &&
        ts.files.includes("test_verify.py: done") &&
        ts.files.includes("test_other.py: created"),
      `Fix #3c: python test_verify.py (33 passed, 0 failed) marks project + test_verify.py done while keeping unrun test_other.py created (files=${JSON.stringify(ts.files)})`,
    );
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  /* ── Fix #1: browser_type clears input with text:"" and clear:true (real headless Chromium) ── */
  const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), "ca-pkg24-browser-"));
  const pageSrv = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><html><body>' +
        '<input id="searchInput" type="text" placeholder="Search books" />' +
        '<div id="status">all</div>' +
        '<script>const i=document.getElementById("searchInput");i.addEventListener("input",()=>{document.getElementById("status").textContent=i.value||"all";});</script>' +
        "</body></html>",
    );
  });
  await new Promise((r) => pageSrv.listen(0, "127.0.0.1", r));
  const pagePort = pageSrv.address().port;
  const bTools = makeBrowserTools({
    headless: () => true,
    workspace: () => tmp3,
    engine: () => "stealth",
    cdpEndpoint: () => "http://localhost:9222",
  });
  const byName = (n) => bTools.find((t) => t.spec.name === n);
  const ctx = { cwd: tmp3, signal: undefined };
  try {
    // Missing text & clear still returns ERROR
    const errMissing = await byName("browser_type").run({}, ctx);
    check(
      errMissing.output.startsWith("ERROR: browser_type needs"),
      `Fix #1: missing text & clear still returns honest error (${errMissing.output.slice(0, 60)})`,
    );

    await byName("browser_navigate").run({ url: `http://127.0.0.1:${pagePort}/` }, ctx);
    const snap1 = await byName("browser_snapshot").run({}, ctx);
    const refMatch = /\[(\d+)\][^[]*Search books/i.exec(snap1.output);
    const inpRef = refMatch ? Number(refMatch[1]) : 0;
    const t1 = await byName("browser_type").run({ ref: inpRef, text: "dune" }, ctx);
    check(t1.output.includes('value="dune"'), `Fix #1: typed 'dune' into searchInput (${t1.output})`);

    const t2 = await byName("browser_type").run({ ref: inpRef, text: "" }, ctx);
    const as2 = await byName("browser_assert").run({ selector: "#status", text: "all" }, ctx);
    check(
      t2.output.startsWith("cleared ") && t2.output.includes('value=""') && as2.output.includes("ASSERT PASS"),
      `Fix #1: browser_type({ref, text:""}) clears input and fires input event (${t2.output}; ${as2.output})`,
    );

    await byName("browser_type").run({ ref: inpRef, text: "atomic" }, ctx);
    const t3 = await byName("browser_type").run({ ref: inpRef, clear: true }, ctx);
    check(
      t3.output.startsWith("cleared ") && t3.output.includes('value=""'),
      `Fix #1: browser_type({ref, clear:true}) also clears input (${t3.output})`,
    );
  } finally {
    try { await byName("browser_close").run({}, ctx); } catch {}
    try { pageSrv.closeAllConnections?.(); } catch {}
    pageSrv.close();
    fs.rmSync(tmp3, { recursive: true, force: true });
  }

  console.log(`\nrca-session88-pkg24: ${pass} passed, ${fail} failed`);
  assert.strictEqual(fail, 0);
  process.exit(0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
