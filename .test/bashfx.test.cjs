/* bashfx.test.cjs — unit harness for the 4 tool-layer scaffolds:
   lintWindowsCommand / pruneFrameworkFrames / errorHintFor / pySyntaxCheck */
const { lintWindowsCommand, pruneFrameworkFrames, errorHintFor, pySyntaxCheck } = require("../dist/tools/index.js");

let n = 0, bad = 0;
function assert(cond, msg) { n++; if (cond) console.log("PASS  " + msg); else { bad++; console.log("FAIL  " + msg); } }

/* ── 1) lintWindowsCommand ───────────────────────────────────────────── */
assert(lintWindowsCommand('start "" /B cmd /c "python main.py > .run.log 2>&1 < NUL"') === null, "lint: start /B recipe accepted");
assert(lintWindowsCommand("mkdir app && cd app && pip install -r requirements.txt") === null, "lint: && chains accepted");
assert(lintWindowsCommand("dir") === null && lintWindowsCommand("cd tests") === null, "lint: plain dir/cd accepted");
assert(lintWindowsCommand("python -c \"print('hi')\"") === null, "lint: double-quoted python -c accepted");
assert(lintWindowsCommand("pytest tests/ -q 2>&1") === null, "lint: pytest with redirection accepted");
assert(lintWindowsCommand("echo $(pwd)") !== null, "lint: $() rejected");
assert(lintWindowsCommand("cat f | grep ERROR") !== null, "lint: | grep rejected");
assert(lintWindowsCommand("cat f | tee out.txt") !== null, "lint: tee rejected");
assert(lintWindowsCommand("ls *.py | xargs wc -l") !== null, "lint: xargs rejected");
assert(lintWindowsCommand("head -20 f.txt") !== null, "lint: head -N rejected");
assert(lintWindowsCommand("echo `ls`") !== null, "lint: backticks rejected");
assert(lintWindowsCommand("echo 'POSIX single-quoted'") !== null, "lint: single-quoted arg rejected");
assert((lintWindowsCommand("echo $(pwd)") || "").includes("REJECTED") && (lintWindowsCommand("cat f | tee o") || "").includes("_runner.py"), "lint: rejection message actionable (runner script hint)");
assert((lintWindowsCommand("echo start $(ls)") || "").startsWith("ERROR: REJECTED"), "lint: rejection starts with ERROR: REJECTED");

/* ── 2) pruneFrameworkFrames ─────────────────────────────────────────── */
const traceback = [
  "Traceback (most recent call last):",
  '  File "C:\\Proj\\.venv\\Lib\\site-packages\\anyio\\to_thread.py", line 56, in run_sync',
  "    return await get_async_backend().run_sync(func)",
  '  File "C:\\Proj\\.venv\\Lib\\site-packages\\starlette\\concurrency.py", line 28, in run_in_threadpool',
  "    return await anyio.to_thread.run_sync(func)",
  '  File "C:\\Proj\\app\\api\\v1\\endpoints\\tasks.py", line 52, in delete_task',
  "    result = await db.execute(select(Task))",
  '  File "C:\\Proj\\app\\db\\session.py", line 18, in get_db',
  "    async with AsyncSessionLocal() as s:",
  "sqlalchemy.exc.OperationalError: (sqlite3.OperationalError) database is locked",
].join("\n");
const pruned = pruneFrameworkFrames(traceback);
assert(pruned.includes("tasks.py"), "prune: app frame kept");
assert(pruned.includes("session.py"), "prune: second app frame kept");
assert(!pruned.includes("anyio"), "prune: anyio frame dropped");
assert(!pruned.includes("starlette"), "prune: starlette frame dropped");
assert(pruned.includes("database is locked"), "prune: exception line kept");
assert(pruned.includes("[third-party framework frames pruned"), "prune: note inserted");
assert(pruneFrameworkFrames("no traceback here\nplain output").includes("plain output"), "prune: non-traceback text untouched");
const compact = "FAILED tests/test_a.py::test_x - assert 1 == 2\n=== 1 failed, 1 passed in 0.4s ===";
assert(pruneFrameworkFrames(compact) === compact, "prune: pytest compact summary untouched");
const cleanTb = 'Traceback (most recent call last):\n  File "C:\\Proj\\app\\main.py", line 5, in <module>\n    run()\nsome.AppError: boom';
assert(!pruneFrameworkFrames(cleanTb).includes("pruned"), "prune: no note when all frames are app frames");

/* ── 3) errorHintFor ─────────────────────────────────────────────────── */
assert((errorHintFor("OperationalError (sqlite3.OperationalError) database is locked") || "").startsWith("HINT: "), "hint: database is locked → HINT");
assert((errorHintFor("sqlite3.OperationalError: no such table: users") || "").includes("create_all"), "hint: no such table → schema init");
assert((errorHintFor("task exception was never retrieved\nterminated with SIGTERM") || "").includes("asyncio.wait_for"), "hint: SIGTERM → wait_for");
(errorHintFor("... timed out waiting ...") || "").includes && assert((errorHintFor("Execution timed out after 30s") || "").includes("asyncio.wait_for"), "hint: timed out → wait_for");
assert((errorHintFor("UnboundLocalError: local variable 'db' referenced before assignment") || "").includes("shadow"), "hint: UnboundLocalError → shadowing");
const mnf = errorHintFor("ModuleNotFoundError: No module named 'httpx'");
assert(mnf !== null && mnf.includes("pip install httpx"), "hint: ModuleNotFoundError captures module name (" + mnf + ")");
assert((errorHintFor("OSError: [WinError 10048] address already in use") || "").includes("PID"), "hint: port in use → PID");
assert((errorHintFor("PermissionError: [WinError 32] The process cannot access the file") || "").includes("PID"), "hint: file in use → PID");
const both = errorHintFor("database is locked\nno such table too");
assert(both !== null && both.split("HINT:").length === 2 && !both.includes("create_all"), "hint: first match wins, exactly one HINT");
assert(errorHintFor("all good\n2 passed") === null, "hint: success output → no hint");

/* ── 4) pySyntaxCheck ────────────────────────────────────────────────── */
(async () => {
  const ok = await pySyntaxCheck("def add(a, b):\n    return a + b\n");
  assert(ok === null, "pycheck: valid code → null" + (ok ? " (got " + ok + ")" : ""));
  const broken = await pySyntaxCheck("def add(a, b)\n    return a + b\n");
  assert(broken !== null && /line 1/.test(broken), "pycheck: missing colon → 'line 1' error (" + broken + ")");
  const indent = await pySyntaxCheck("def add():\nreturn 1\n");
  assert(indent !== null && indent.includes("line 2"), "pycheck: bad indentation caught (" + indent + ")");
  const empty = await pySyntaxCheck("");
  assert(empty === null, "pycheck: empty content → null (no false alarm)");
  console.log(bad === 0 ? `\nHARNESS OK — all ${n} cases PASS` : `\nHARNESS FAILED — ${bad}/${n}`);
  process.exit(bad === 0 ? 0 : 1);
})();
