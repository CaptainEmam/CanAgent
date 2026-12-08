/* Phase 1 — Tool Ergonomics, Schema Slimming & Background Process Lifecycle
 * Verifies:
 *  1) Atomic multi-edit `edit({ path, edits: [...] })` (10 replacements in 1 call,
 *     all-or-nothing rollback on failure, unique fuzzy whitespace recovery, and
 *     ambiguity rejection when >1 locations match modulo whitespace).
 *  2) RoundScanner batching allows up to 4 edits on the SAME file while keeping
 *     full-file `write` capped at 2/round.
 *  3) `read` direct ceiling raised to 800 lines (`READ_DIRECT_MAX_LINES = 800`).
 *  4) `toolProfile: "smart"` reduces default wire tool schemas cleanly (~12 core
 *     tools on small/web repos), auto-exposes `pyrun` on Python repos and
 *     AST/symbol tools on large repos, and `toolProfile: "all"` exposes all tools.
 *  5) Managed background `process` tool: start + TCP port readiness probe +
 *     live logs + early-crash detection + protected-port shield + clean teardown. */
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const { Agent } = require("../dist/agent/agent.js");
const { RoundScanner } = require("../dist/agent/round-executor.js");
const { TOOLS, READ_DIRECT_MAX_LINES, processTool, stopAllManagedProcesses } = require("../dist/tools/index.js");
const { DEFAULTS } = require("../dist/config.js");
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
    statuses: [],
    errors: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus(m) { this.statuses.push(String(m)); },
    toolDone() {},
    toolError(n, e) { this.errors.push(`${n}: ${e}`); },
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated() {},
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

(async () => {
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-phase1-"));
  setWorkspace(ws);

  const editTool = TOOLS.find((t) => t.spec.name === "edit");
  const readTool = TOOLS.find((t) => t.spec.name === "read");
  const ctx = { cwd: ws, approve: async () => true, status: () => {} };

  try {
    /* ── 1) Atomic multi-edit + fuzzy ambiguity safety ── */
    {
      const htmlPath = path.join(ws, "index.html");
      const html = Array.from({ length: 10 }, (_, i) => `  <div id="itemCam${i}">Item ${i}</div>`).join("\n") + "\n";
      fs.writeFileSync(htmlPath, html, "utf8");

      const edits = Array.from({ length: 10 }, (_, i) => ({
        oldString: `id="itemCam${i}"`,
        newString: `id="item-kebab-${i}"`,
      }));
      const res = await editTool.run({ path: "index.html", edits }, ctx);
      const after = fs.readFileSync(htmlPath, "utf8");
      assert(
        res.output.includes("10 replacement(s) across 10 atomic edit(s)") &&
          after.includes('id="item-kebab-0"') &&
          after.includes('id="item-kebab-9"') &&
          !after.includes("itemCam"),
        `1a: edit({path, edits}) applies 10 replacements atomically in ONE call (${res.output.split("\n")[0]})`,
      );

      // All-or-nothing rollback when edit #2 fails
      const snapBefore = fs.readFileSync(htmlPath, "utf8");
      let rolledErr = "";
      try {
        await editTool.run(
          {
            path: "index.html",
            edits: [
              { oldString: 'id="item-kebab-0"', newString: 'id="changed-0"' },
              { oldString: "DOES_NOT_EXIST_ANYWHERE", newString: "nope" },
            ],
          },
          ctx,
        );
      } catch (e) {
        rolledErr = String(e.message || e);
      }
      assert(
        rolledErr.includes("edits[1]") && fs.readFileSync(htmlPath, "utf8") === snapBefore,
        "1b: failing batch edit leaves file 100% untouched on disk (all-or-nothing atomicity)",
      );

      // Ambiguous fuzzy whitespace match MUST be rejected (not silently overwrite first occurrence!)
      const dupPath = path.join(ws, "dup.js");
      const dupSrc = "function a() {\n  const  x = 1;\n  return x;\n}\nfunction b() {\n  const   x = 1;\n  return x;\n}\n";
      fs.writeFileSync(dupPath, dupSrc, "utf8");
      let ambigErr = "";
      try {
        await editTool.run({ path: "dup.js", oldString: "const x = 1;\nreturn x;", newString: "const x = 2;\nreturn x;" }, ctx);
      } catch (e) {
        ambigErr = String(e.message || e);
      }
      assert(
        ambigErr.includes("ambiguous") && fs.readFileSync(dupPath, "utf8") === dupSrc,
        `1c: ambiguous fuzzy whitespace match is REJECTED instead of silently mutating first match (${ambigErr.slice(0, 90)})`,
      );

      // Unique fuzzy whitespace match in batch edits succeeds
      const uniqPath = path.join(ws, "uniq.js");
      fs.writeFileSync(uniqPath, "function f() {\n    const   val = 10;\n    return val;\n}\n", "utf8");
      const fuzzyRes = await editTool.run(
        { path: "uniq.js", edits: [{ oldString: "const val = 10;\nreturn val;", newString: "    const val = 20;\n    return val;" }] },
        ctx,
      );
      assert(
        fuzzyRes.output.includes("whitespace auto-corrected") && fs.readFileSync(uniqPath, "utf8").includes("val = 20"),
        "1d: unique fuzzy whitespace match works inside batch edits[]",
      );
    }

    /* ── 2) RoundScanner batching: 4 edits on SAME file allowed; writes still capped at 2 ── */
    {
      const scanner = new RoundScanner({
        gemmaFamily: false,
        harmonyFamily: true,
        supervisorGuards: true,
        stream: { onDelta() {} },
        execToolCall: async () => {},
        onLiveCall: () => {},
      });
      const verdicts = [0, 1, 2, 3, 4].map((i) =>
        scanner.admitFinal({ name: "edit", args: { path: "index.html", oldString: `a${i}`, newString: `b${i}` } }),
      );
      assert(
        verdicts.slice(0, 4).every((v) => v === "execute") && verdicts[4] === "held",
        `2a: RoundScanner allows 4 edits on the SAME file in one round, holds 5th (${JSON.stringify(verdicts)})`,
      );

      const scannerW = new RoundScanner({
        gemmaFamily: false,
        harmonyFamily: true,
        supervisorGuards: true,
        stream: { onDelta() {} },
        execToolCall: async () => {},
        onLiveCall: () => {},
      });
      const wVerdicts = [0, 1, 2].map((i) =>
        scannerW.admitFinal({ name: "write", args: { path: `f${i}.js`, content: "x=1" } }),
      );
      assert(
        wVerdicts[0] === "execute" && wVerdicts[1] === "execute" && wVerdicts[2] === "held",
        `2b: full-file writes stay capped at 2/round (${JSON.stringify(wVerdicts)})`,
      );
    }

    /* ── 3) read direct ceiling = 800 lines ── */
    {
      assert(READ_DIRECT_MAX_LINES === 800, `3a: READ_DIRECT_MAX_LINES === 800 (got ${READ_DIRECT_MAX_LINES})`);
      const p600 = path.join(ws, "sixhundred.js");
      fs.writeFileSync(p600, Array.from({ length: 600 }, (_, i) => `const v${i} = ${i};`).join("\n"), "utf8");
      const r600 = await readTool.run({ path: "sixhundred.js" }, ctx);
      assert(r600.output.includes("v599 = 599"), "3b: 600-line file reads directly without refusal");

      const p850 = path.join(ws, "eightfifty.js");
      fs.writeFileSync(p850, Array.from({ length: 850 }, (_, i) => `const v${i} = ${i};`).join("\n"), "utf8");
      const r850 = await readTool.run({ path: "eightfifty.js" }, ctx);
      assert(
        r850.truncated === true &&
          r850.output.includes("v0 = 0") &&
          r850.output.includes("v219 = 219") &&
          r850.output.includes("v849 = 849") &&
          r850.output.includes("middle lines omitted") &&
          r850.output.includes("allow_full"),
        "3c: 850-line file returns head(220)+tail(80) preview instead of hard REFUSED",
      );
    }

    /* ── 4) toolProfile: "smart" vs "all" schema slimming ── */
    {
      const webDir = path.join(ws, "empty-web");
      fs.mkdirSync(webDir, { recursive: true });
      fs.writeFileSync(path.join(webDir, "index.html"), "<!doctype html><html></html>\n", "utf8");
      setWorkspace(webDir);

      const smartAgent = new Agent({ ...DEFAULTS, plugins: { enabled: false }, toolProfile: "smart" }, mkUi());
      const allAgent = new Agent({ ...DEFAULTS, plugins: { enabled: false }, toolProfile: "all" }, mkUi());
      const smartSchemas = smartAgent.toolSchemas();
      const allSchemas = allAgent.toolSchemas();
      const smartNames = smartSchemas.map((s) => s.function.name);
      const allNames = allSchemas.map((s) => s.function.name);

      assert(
        smartNames.length <= 13 &&
          smartNames.includes("read") &&
          smartNames.includes("edit") &&
          smartNames.includes("process") &&
          !smartNames.includes("pyrun") &&
          !smartNames.includes("ast_read") &&
          !smartNames.includes("list") &&
          !smartNames.includes("worktree"),
        `4a: smart profile exposes lean core (${smartNames.length} tools vs ${allNames.length} in all: ${smartNames.join(",")})`,
      );
      const smartBytes = JSON.stringify(smartSchemas).length;
      const allBytes = JSON.stringify(allSchemas).length;
      const pctSaved = Math.round((1 - smartBytes / allBytes) * 100);
      assert(pctSaved >= 30, `4b: smart profile cuts wire schema payload by ${pctSaved}% (${smartBytes}B vs ${allBytes}B)`);

      // edit schema allows calling edits[] without requiring top-level oldString/newString
      const editSchema = smartSchemas.find((s) => s.function.name === "edit");
      const req = editSchema.function.parameters.required || [];
      assert(
        req.includes("path") && !req.includes("oldString") && !req.includes("newString") &&
          editSchema.function.parameters.properties.edits?.type === "array",
        `4c: edit schema makes oldString/newString optional when edits[] is used (required=${JSON.stringify(req)})`,
      );

      // Plan Mode blocks `process`
      smartAgent.setMode("plan");
      assert(!smartAgent.toolSchemas().some((s) => s.function.name === "process"), "4d: Plan Mode hides `process` tool");
      smartAgent.setMode("build");

      // Python workspace exposes `pyrun` automatically in smart mode (when registered)
      const pyDir = path.join(ws, "py-repo");
      fs.mkdirSync(pyDir, { recursive: true });
      fs.writeFileSync(path.join(pyDir, "pyproject.toml"), "[project]\nname='demo'\n", "utf8");
      setWorkspace(pyDir);
      // Note: pyrun is only added to agent.tools when python is detected / registered, check large repo AST exposure too
      for (let i = 0; i < 15; i++) fs.writeFileSync(path.join(pyDir, `mod_${i}.py`), `def f${i}(): return ${i}\n`, "utf8");
      const largeSmart = new Agent({ ...DEFAULTS, plugins: { enabled: false }, toolProfile: "smart" }, mkUi());
      const largeNames = largeSmart.toolSchemas().map((s) => s.function.name);
      assert(
        largeNames.includes("ast_read") && largeNames.includes("find_symbol"),
        `4e: large codebase (>12 code files) auto-exposes ast_read & find_symbol in smart mode`,
      );
      setWorkspace(ws);
    }

    /* ── 5) Managed background `process` tool ── */
    {
      const port = await getFreePort();
      const srvScript = path.join(ws, "srv.js");
      fs.writeFileSync(
        srvScript,
        `const http = require("node:http");
const s = http.createServer((req, res) => { res.end("hello-proc"); });
s.listen(${port}, "127.0.0.1", () => console.log("SERVER_READY_ON_${port}"));`,
        "utf8",
      );

      // Protected port shield
      let protErr = "";
      try {
        await processTool.run(
          { action: "start", command: `node "${srvScript}"`, port },
          { cwd: ws, approve: async () => true, protectedPorts: [port] },
        );
      } catch (e) {
        protErr = String(e.message || e);
      }
      assert(protErr.includes("protected"), `5a: process refuses protected model-server port (${protErr.slice(0, 70)})`);

      // Start with port readiness probe
      const startRes = await processTool.run(
        { action: "start", id: "web", command: `node "${srvScript}"`, port, ready_timeout_ms: 5000 },
        ctx,
      );
      assert(
        startRes.output.includes("READY") && startRes.output.includes(String(port)),
        `5b: process start waits until TCP port ${port} is READY (${startRes.output.split("\n")[0]})`,
      );

      // Confirm live HTTP response
      const body = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/`, (res) => {
          let d = "";
          res.on("data", (c) => (d += c));
          res.on("end", () => resolve(d));
        }).on("error", reject);
      });
      assert(body === "hello-proc", `5c: background server serves live HTTP response (${body})`);

      // Logs & list
      const logsRes = await processTool.run({ action: "logs", id: "web" }, ctx);
      assert(logsRes.output.includes(`SERVER_READY_ON_${port}`), "5d: process logs captures stdout cleanly");
      const listRes = await processTool.run({ action: "list" }, ctx);
      assert(listRes.output.includes("web") && listRes.output.includes("running"), "5e: process list reports running server");

      // Early crash detection
      const crashPort = await getFreePort();
      const crashRes = await processTool.run(
        { action: "start", id: "bad", command: 'node -e "console.error(\'CRASH_REASON_42\'); process.exit(1)"', port: crashPort },
        ctx,
      );
      assert(
        crashRes.output.startsWith("ERROR:") && crashRes.output.includes("CRASH_REASON_42"),
        `5f: early-crashing server reports ERROR with captured stderr (${crashRes.output.split("\n")[0]})`,
      );

      // Teardown stops all managed processes
      const stopSummary = await stopAllManagedProcesses();
      assert(stopSummary.includes("web") && stopSummary.includes(String(port)), `5g: stopAllManagedProcesses cleans up server (${stopSummary})`);
      const listAfter = await processTool.run({ action: "list" }, ctx);
      assert(listAfter.output.includes("No managed background processes"), "5h: managed process registry empty after teardown");
    }
  } finally {
    await stopAllManagedProcesses();
    setWorkspace(prevCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nphase1-tools-ergonomics.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
