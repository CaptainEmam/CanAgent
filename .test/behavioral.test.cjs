/* behavioral.test.cjs — FIXED REGRESSION SUITE ("zero drift" benchmark).
   Every previously-observed failure vector gets a deterministic check;
   MUST be run after ANY prompt/tool/guard change. Vectors:
     V1 POSIX syntax leakage at cmd.exe (shell interceptor)
     V2 mock/scope downgrade drift (prompt integrity)
     V3 fabricated reports (prompt integrity)
     V4 async event-loop hangs (contextual hint)
     V5 broken tool-call JSON (pruner/repair)
     V6 identical-call repetition (intra-message dup cap)
     V7 persistent-failure blind fixing (failure-streak guard)
     V8 same-file edit churn (circuit breaker, incl. reset-on-success)
     V9 zombie server left running (teardown — REAL spawn + REAL kill)
     V10 scratchpad / V11 Windows shell / V12 concurrency template (prompts) */
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { lintWindowsCommand, pruneFrameworkFrames, errorHintFor } = require("../dist/tools/index.js");
const { extractSpawnPorts, pidsListeningOnPort, teardownSpawnedWith } = require("../dist/agent/teardown.js");
const fs = require("fs");
const path = require("path");
const { exec } = require("child_process");

let n = 0, bad = 0;
function assert(c, msg) { n++; if (c) console.log("PASS  " + msg); else { bad++; console.log("FAIL  " + msg); } }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const ui = {
  warns: [],
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warn(m) { this.warns.push(m); },
  approveTool: async () => true, renderMarkdown() {},
};
const cfg = loadConfig();
cfg.maxIterations = 15;
// all classic scripted cases model the TEXT protocol (gemma) — force it off
// AND pin a gemma-family model (the LIVE config names gpt-oss, which would
// arm the harmony-behavior guards inside these gemma-path tests)
cfg.nativeTools = false;
cfg.model = "qwen2.5-coder:7b";
// plugin isolation: no MCP children / status warns inside scripted loops
cfg.plugins = { enabled: false };

function scriptedAgent(script) {
  const agent = new Agent(cfg, ui);
  let i = 0;
  agent.provider = {
    chatAuto: async (_msgs, onDelta) => {
      const text = script[Math.min(i++, script.length - 1)];
      onDelta(text);
      return { content: text, finishReason: "stop" };
    },
  };
  return agent;
}

(async () => {
  /* ── V1: POSIX leak vector ─────────────────────────────────────────── */
  assert(lintWindowsCommand("cat x | grep y") !== null, "V1 lint blocks pipe-to-grep");
  assert(lintWindowsCommand("echo $(ls)") !== null, "V1 lint blocks $() substitution");
  assert(lintWindowsCommand('start "" /B cmd /c "python app.py > .run.log 2>&1 < NUL"') === null, "V1 lint keeps the verify recipe");
  assert(lintWindowsCommand("mkdir app && cd app && git init") === null, "V1 lint keeps && chains");

  /* ── V4: async-hang hint vector ────────────────────────────────────── */
  assert((errorHintFor("Execution terminated with SIGTERM") || "").includes("asyncio.wait_for"), "V4 SIGTERM → wait_for hint");
  assert((errorHintFor("exception: TimeoutError on read()") || "").includes("asyncio.wait_for"), "V4 TimeoutError → wait_for hint");

  /* ── V5: decisive-frame survival through the traceback pruner ──────── */
  assert(
    (pruneFrameworkFrames('Traceback (most recent call last):\n  File "C:\\x\\.venv\\Lib\\site-packages\\starlette\\routing.py", line 1, in app\n    await f()\n  File "C:\\x\\app\\main.py", line 9, in <module>\n    run()\nFastAPIError: Invalid args for response field!') || "").includes("app\\main.py"),
    "V5 prune keeps the decisive app frame",
  );

  /* ── V9 units: spawn-port registry + netstat parsing ───────────────── */
  assert(eq(extractSpawnPorts('start "" /B cmd /c "python -m uvicorn app.main:app --port 8000 > .run.log 2>&1 < NUL"'), [8000]), "V9 uvicorn spawn recipe → port 8000");
  assert(eq(extractSpawnPorts("curl http://127.0.0.1:8000/health"), []), "V9 curl-only command harvests NOTHING (user servers untouched)");
  assert(eq(extractSpawnPorts("pytest -q"), []), "V9 pytest harvests nothing");
  assert(eq(extractSpawnPorts("pip install uvicorn"), []), "V9 pip install uvicorn harvests nothing (no port ref)");
  assert(eq(extractSpawnPorts('start "" /B cmd /c "python -m http.server localhost:51731"'), [51731]), "V9 http.server localhost:PORT → 51731");
  const fakeNetstat = [
    "  TCP    127.0.0.1:51731        0.0.0.0:0              LISTENING       4242",
    "  TCP    127.0.0.1:59999        0.0.0.0:0              LISTENING       4242",
    "  TCP    127.0.0.1:51731        8.8.8.8:443            ESTABLISHED     8888",
  ].join("\r\n");
  assert(eq(pidsListeningOnPort(fakeNetstat, 51731), [4242]), "V9 netstat parse: exact port+LISTENING → PID 4242");
  assert(eq(pidsListeningOnPort(fakeNetstat, 8000), []), "V9 netstat parse: absent port → []");
  const killedCmds = [];
  let calls = 0;
  const summary = await teardownSpawnedWith(async (cmd) => { killedCmds.push(cmd); return ++calls === 1 ? fakeNetstat : ""; }, [51731, 59999]);
  assert(killedCmds.includes("taskkill /F /PID 4242"), "V9 teardown kills by EXACT PID (4242)");
  assert(!killedCmds.some((c) => /taskkill \/F \/IM|PID 8888/.test(c)), "V9 never kills by image name or the unrelated ESTABLISHED pid (8888)");
  assert(summary.includes("51731") && summary.includes("4242"), "V9 teardown summary names port+PID");

  /* ── V6: intra-message duplicate cap ───────────────────────────────── */
  ui.warns.length = 0;
  const a6 = scriptedAgent([
    '<mtool>\n{"name":"edit","args":{"path":"ghost.py","oldString":"a","newString":"b"}}\n</mtool>\n<mtool>\n{"name":"edit","args":{"path":"ghost.py","oldString":"a","newString":"b"}}\n</mtool>\n<mtool>\n{"name":"edit","args":{"path":"ghost.py","oldString":"a","newString":"b"}}\n</mtool>',
    "closed after duplicate guard.",
  ]);
  await a6.run("V6 dup guard");
  const h6 = a6.visibleMessages();
  assert(h6.filter((m) => m.role === "user" && m.content.startsWith('<mresult tool="edit"')).length === 2, "V6 identical failed edits executed at most 2 per message");
  assert(h6.some((m) => m.content.includes('"protocol"')), "V6 duplicate feedback reached history");
  assert(ui.warns.some((w) => w.includes("duplicate ")), "V6 user saw the dup warning");

  /* ── V7: persistent-failure streak (args differ every round) ───────── */
  ui.warns.length = 0;
  const fails = Array.from({ length: 7 }, (_, k) => `<mtool>\n{"name":"bash","args":{"command":"cmd /c exit ${30 + k}"}}\n</mtool>`);
  const a7 = scriptedAgent([...fails, "recovered after diagnostic feedback."]);
  await a7.run("V7 failure streak");
  const h7 = a7.visibleMessages();
  assert(h7.filter((m) => m.content.includes("STOP EDITING. You have now failed MANY")).length === 1, "V7 diagnostic-first feedback fired exactly once (at round 6)");
  assert(ui.warns.some((w) => w.includes("diagnostic-first feedback sent")), "V7 user informed of the diagnostic redirect");

  /* ── V8: edit-churn circuit breaker (same file, 3 failing rounds) ──── */
  ui.warns.length = 0;
  const editOn = (suffix) => `<mtool>\n{"name":"edit","args":{"path":"missing_module.py","oldString":"v${suffix}","newString":"w${suffix}"}}\n</mtool>`;
  const a8 = scriptedAgent([
    editOn(1), editOn(2), editOn(3),   // 3 consecutive failing rounds on ONE file → PAUSE + reflection gate
  "REFLECTION: hypothesis: the last three edits guessed the file contents. root cause: I never read the target file first. plan: read it, then edit the exact lines.",                                       // the deposit OPENS the gate (post-fix agent behavior)
    editOn(4), editOn(5), editOn(6),   // keeps churning → hard stop at 6
    "never reached (churn stop)",
  ]);
  await a8.run("V8 churn breaker");
  const h8 = a8.visibleMessages();
  const pauses = h8.filter((m) => m.content.includes("PAUSE: your last 3 write/edit rounds on"));
  assert(pauses.length === 1, "V8 churn: PAUSE feedback pushed exactly once (got " + pauses.length + ")");
  assert(ui.warns.some((w) => w.includes("diagnostic-first feedback sent")), "V8 churn: user saw the churn warning");
  const execCounts = h8.filter((m) => m.role === "user" && m.content.startsWith('<mresult tool="edit"')).length;
  assert(execCounts === 6, "V8 churn: hardened stop AT the 6th same-file round (edits=" + execCounts + ")");
  // DEEP AUDIT P1-1 (2026-11-04): supervisorGuards now run for EVERY model —
  // the text-protocol flagship (Qwen) gets the SUPERVISOR churn path (read-
  // first strategy redirect, loop continues) instead of the old bare hard-stop.
  assert(h8.some((m) => m.content.includes("never reached")), "V8 churn: supervisor redirect continues the loop (scripted round ran)");
  assert(ui.warns.some((w) => w.includes("directed to read and preserve architecture")), "V8 churn: supervisor redirect warning to the user");

  /* ── V8b: churn resets ONLY on a REAL passing verification (21bf1dd),
   *         NOT on trivial print probes like `echo` ─────────────────── */
  ui.warns.length = 0;
  const a8b = scriptedAgent([
    editOn("reset-1"),
    '<mtool>\n{"name":"bash","args":{"command":"python -m pytest -q"}}\n</mtool>',
    editOn("reset-2"),
    editOn("reset-3"),  // only 2 consecutive since real passing test → NO pause
    "done, no pause fired.",
  ]);
  a8b.tools.set("bash", {
    spec: a8b.tools.get("bash").spec,
    run: async () => ({ output: "stdout:\n1 passed in 0.05s\nexit code: 0 (success)" }),
  });
  await a8b.run("V8b churn reset");
  const h8b = a8b.visibleMessages();
  assert(!h8b.some((m) => m.content.includes("PAUSE: your last 3 write/edit rounds")), "V8b passing verification between edits resets the churn counter (no false PAUSE)");
  assert(h8b.some((m) => m.role === "user" && m.content.includes("1 passed")), "V8b passing test output observed");

  // Companion 21bf1dd check: trivial `echo` print probe does NOT erase churn streak
  const a8bProbe = scriptedAgent([
    editOn("probe-1"),
    '<mtool>\n{"name":"bash","args":{"command":"echo churn-reset"}}\n</mtool>',
    editOn("probe-2"),
    editOn("probe-3"),
    "paused as expected.",
  ]);
  await a8bProbe.run("V8b print probe does not reset churn");
  const h8bProbe = a8bProbe.visibleMessages();
  assert(h8bProbe.some((m) => m.content.includes("PAUSE: your last 3 write/edit rounds")), "V8b-probe trivial echo does NOT reset edit churn counter (21bf1dd contract)");

  /* ── V13: double-escaped writer rescue (real session disease) ───────── */
  const rescueBody = "<mtool>\n" + String.raw`{"name":"write","args":{"content":"print(\"rescued\")\n    x = 1\n","path\":\"bf_rescue.py\"}}`  + "\n</mtool>";
  const b13 = Agent ? null : null; void b13;
  {
    const { parseOneTool } = require("../dist/agent/agent.js");
    const r = parseOneTool(rescueBody.replace("<mtool>\n", "").replace("\n</mtool>", ""));
    assert(r && r.name === "write" && r.args.path === "bf_rescue.py" && String(r.args.content).includes("print("), "V13 double-escaped giant write RESCUED (real-body shape)");
  }

  /* ── V14: intra-message identical-call spam + collapse (pip×49 vector) ─ */
  const { collapseRepeatedBlocks } = require("../dist/agent/agent.js");
  const pipBlock = '<mtool>\n{"name":"bash","args":{"command":"echo bf-pip"}}\n</mtool>';
  const spy = pipBlock.repeat(13);
  assert((collapseRepeatedBlocks(spy).match(/bf-pip/g) || []).length === 2, "V14 collapse keeps exactly 2 of 13 identical blocks");

  /* ── V15: top-level straggler salvage (real bodies, session 23-25) ───── */
  {
    const { parseOneTool, salvageTrailingArgs } = require("../dist/agent/agent.js");
    const fx = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures-writer-mangle.json"), "utf8"));
    const r41 = parseOneTool(fx.trailing_tiny_edit);
    assert(r41 !== null && r41.name === "edit", "V15a tiny-edit trailing body RESCUED (real [41])");
    assert(r41 && typeof r41.args.newString === "string" && r41.args.newString.length > 200, "V15a newString decoded intact");
    assert(r41 && typeof r41.args.oldString === "string" && r41.args.oldString.length > 200, "V15a oldString present (root-key merge)");
    assert(r41 && r41.args.path === "chaos_cluster/node.py", "V15a path scraped from trailing stragglers");
    void salvageTrailingArgs;
    const r39 = parseOneTool(fx.trailing_tiny_edit_variant);
    assert(r39 !== null && r39.name === "edit" && !!r39.args.path, "V15b missing-final-brace variant RESCUED (real [39])");
    const r26 = parseOneTool(fx.bad_escape_giant_edit);
    assert(r26 !== null && r26.name === "edit" && String(r26.args.newString).length > 6000, "V15c bad-escape giant edit RESCUED (real [26])");
    assert(r26 && String(r26.args.newString).includes("granted = False"), "V15c stray \\-space dropped, real code text decoded");
    assert(r26 && String(r26.args.newString).includes("\n"), "V15c escapes are REAL newlines in the decoded content");
    const r28 = parseOneTool(fx.bad_escape_giant_write);
    assert(r28 !== null && r28.name === "write" && String(r28.args.content).length > 6000, "V15d bad-escape giant write RESCUED (real [28])");
    // a VALID body must never be "salvaged" (no false positive rewriting)
    assert(salvageTrailingArgs(`{"name":"bash","args":{"command":"echo ok"}}`) === null, "V15e salvage is a no-op parse on valid JSON");
  }

  /* ── V16: same-broken-body structural feedback (malformed-cap refinement) */
  {
    const junkBody = '<mtool>\n{"name":"bash","args":{command}: "echo x"}}\n</mtool>';
    const a16 = scriptedAgent([junkBody, junkBody, junkBody, "checked, now fixed."]);
    await a16.run("v16 structural feedback");
    const h16 = a16.visibleMessages();
    assert(h16.filter(m => m.content.includes("Rewrite it now")).length === 2, "V16 generic rewrite feedback used for rounds 1-2 only");
    assert(h16.some(m => m.content.includes("IDENTICAL malformed tool call")), "V16 structural feedback replaces generic text on 3rd identical junk round");
  }

  /* ── V9 integration: REAL zombie teardown (spawn → end-of-turn kill) ─ */
  const TEAR_PORT = 51000 + Math.floor(Math.random() * 4000);
  const isListening = () => new Promise((res) => {
    exec("netstat -ano -p tcp", (e, out) =>
      res(new RegExp(":" + TEAR_PORT + "\\s+\\S+\\s+LISTENING", "i").test(String(out))));
  });
  ui.warns.length = 0;
  const a9 = scriptedAgent([
    `<mtool>\n{"name":"bash","args":{"command":"start \\"\\" /B cmd /c \\"python -m http.server ${TEAR_PORT} > NUL 2>&1 < NUL\\""}}\n</mtool>`,
    `<mtool>\n{"name":"bash","args":{"command":"node -e \\"const net=require('net');const t=Date.now()+8000;(function p(){const s=net.connect(${TEAR_PORT},'127.0.0.1',()=>{console.log('UP');s.end();});s.on('error',()=>Date.now()<t?setTimeout(p,150):process.exit(1));})();\\""}}\n</mtool>`,
    "task done — and I deliberately did NOT stop the server (the teardown harness handles it).",
  ]);
  await a9.run("V9 zombie teardown");
  await new Promise((r) => setTimeout(r, 2500)); // taskkill needs a beat
  const still = await isListening();
  assert(!still, "V9 zombie server on " + TEAR_PORT + " was force-stopped at end of turn");
  assert(ui.warns.some((w) => w.includes("🧹 teardown: stopped leftover processes")), "V9 teardown reported to the UI with port+PID");

  /* ── V17: NATIVE tools protocol vector (harmony/gpt-oss) ───────────── */
  /* Non-streaming chatTools() calls with real tool_calls → role:"tool"
     mresult + auto-continue + toolCalls metadata on the assistant message.
     Mirrors loop case 19 but through THIS suite's harness so the native path
     survives behavioral regressions too. */
  {
    const nativeAgent = new Agent(cfg, ui);
    nativeAgent.nativeTools = true; // simulate harmony-family detection
    let natRound = 0;
    nativeAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        natRound++;
        if (natRound === 1)
          return {
            content: "سأشغّل الأمر المطلوب.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "call_v17", name: "bash", args: { command: "echo behavioral-native-ok" } }],
          };
        return { content: "V17 done: behavioral-native-ok ظهر في المخرجات، المهمة اكتملت.", finishReason: "stop" };
      },
    };
    await nativeAgent.run("V17 native vector");
    const h17 = nativeAgent.visibleMessages();
    assert(natRound === 2, "V17 exactly 2 rounds (tool round + plain reply round)");
    assert(h17.some(m => m.role === "tool" && m.content.includes("behavioral-native-ok") && m.content.includes("exit code: 0")), "V17 native tool_call executed with role:\"tool\" mresult");
    assert(!h17.some(m => m.role === "user" && m.content.startsWith("<mresult")), "V17 no user-role mresult echo in native mode");
    const a17msg = nativeAgent.history.find(m => m.role === "assistant" && Array.isArray(m.toolCalls));
    assert(a17msg && a17msg.toolCalls.length === 1 && a17msg.toolCalls[0].name === "bash" && a17msg.toolCalls[0].args.command === "echo behavioral-native-ok", "V17 assistant message carries toolCalls metadata (session restore)");
    assert(typeof a17msg.tool_call_id === "undefined" && nativeAgent.history.some(m => m.role === "tool" && m.tool_call_id === "call_v17"), "V17 tool result anchored to the tool_call id (OpenAI continuation)");
  }

  /* ── V18: PHANTOM-POLISH lock (write → verified → rewrite = BLOCKED) ── */
  {
    ui.warns.length = 0;
    const w1 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n"}}\n</mtool>';
    const vfy = '<mtool>\n{"name":"bash","args":{"command":"python -m compileall done.py"}}\n</mtool>';
    const w2 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n# tweak\\n"}}\n</mtool>';
    const w3 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n# tweak2\\n"}}\n</mtool>';
    const w4 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n# tweak3\\n"}}\n</mtool>';
    const a18 = scriptedAgent([w1, vfy, w2, w3, w4]);
    await a18.run("V18 phantom polish");
    const h18 = a18.visibleMessages();
    assert(h18.filter((m) => m.content.includes("FILE LOCKED: done.py")).length === 2, "V18 first 2 phantom rewrites LOCKED with completion feedback (got " + h18.filter((m) => m.content.includes("FILE LOCKED")).length + ")");
    assert(ui.warns.filter((w) => w.includes("already written and VERIFIED successfully this turn")).length === 2, "V18 user warned for both locked rewrites");
    assert(ui.warns.some((w) => w.includes("model kept rewriting finished files")), "V18 3rd phantom rewrite ended the turn (supervisor hard stop)");
    assert(!h18.some((m) => m.content.includes("Overwrote done.py")), "V18 3rd rewrite NEVER executed (no overwrite result)");
  }

  /* ── V19: failure exemption — an ACTIVE error unlocks a verified file ─ */
  {
    ui.warns.length = 0;
    const w1 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n"}}\n</mtool>';
    const vfy = '<mtool>\n{"name":"bash","args":{"command":"python -m compileall done.py"}}\n</mtool>';
    const fail = '<mtool>\n{"name":"bash","args":{"command":"cmd /c exit 7"}}\n</mtool>';
    const fix = '<mtool>\n{"name":"edit","args":{"path":"done.py","oldString":"x = 1","newString":"x = 2"}}\n</mtool>';
    const fin = "V19 done: عدّلت الملف بعد خطأ حقيقي.";
    const a19 = scriptedAgent([w1, vfy, fail, fix, fin]);
    await a19.run("V19 failure exemption");
    const h19 = a19.visibleMessages();
    assert(!h19.some((m) => m.content.includes("FILE LOCKED")), "V19 error-driven edit to a verified file is NEVER blocked");
    assert(h19.some((m) => m.content.includes("Edited done.py")), "V19 the fix edit actually executed after the failure");
    try { fs.unlinkSync("done.py"); } catch { /* */ }
  }

  /* ── V20: verification CLASS (live session bug) — a diagnostic script that
     passes (echo / python _runner.py) does NOT lock files as "verified";
     only a verification-class command (pytest / compileall) does ── */
  {
    ui.warns.length = 0;
    const w1 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n"}}\n</mtool>';
    const diag = '<mtool>\n{"name":"bash","args":{"command":"echo diagnostic-run"}}\n</mtool>';
    const w2 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n# real fix\\n"}}\n</mtool>';
    const vfy = '<mtool>\n{"name":"bash","args":{"command":"python -m compileall done.py"}}\n</mtool>';
    const w3 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n# phantom\\n"}}\n</mtool>';
    const fin = "V20 done: التشخيص مش تحقق.";
    const a20 = scriptedAgent([w1, diag, w2, vfy, w3, fin]);
    await a20.run("V20 verification class");
    const h20 = a20.visibleMessages();
    assert(!h20.some((m) => m.content.includes("FILE LOCKED") && m.content.includes("echo")), "V20 diagnostic-only success never locks (echo is not verification)");
    assert(h20.some((m) => m.content.includes("Overwrote done.py")), "V20 rewrite after a diagnostic-only pass EXECUTED (no false lock)");
    assert(h20.filter((m) => m.content.includes("FILE LOCKED: done.py")).length === 1, "V20 compileall success DOES lock the file (got " + h20.filter((m) => m.content.includes("FILE LOCKED")).length + ")");
    try { fs.unlinkSync("done.py"); } catch { /* */ }
  }

  /* ── V21: a FAILING round un-verifies everything (live session: pytest
     exit 5, then a passing diagnostic, then the fix was LOCKED) ── */
  {
    ui.warns.length = 0;
    const w1 = '<mtool>\n{"name":"write","args":{"path":"done.py","content":"x = 1\\n"}}\n</mtool>';
    const vfy = '<mtool>\n{"name":"bash","args":{"command":"python -m compileall done.py"}}\n</mtool>';
    const red = '<mtool>\n{"name":"bash","args":{"command":"cmd /c exit 5"}}\n</mtool>';
    const fix = '<mtool>\n{"name":"edit","args":{"path":"done.py","oldString":"x = 1","newString":"x = 2"}}\n</mtool>';
    const fin = "V21 done: النتيجة الحمراء فكت القفل.";
    const a21 = scriptedAgent([w1, vfy, red, fix, fin]);
    await a21.run("V21 red suite unlocks");
    const h21 = a21.visibleMessages();
    assert(!h21.some((m) => m.content.includes("FILE LOCKED")), "V21 failing round after verification CLEARS the lock (fix not blocked)");
    assert(h21.some((m) => m.content.includes("Edited done.py")), "V21 the fix edit executed after the red round");
    try { fs.unlinkSync("done.py"); } catch { /* */ }
  }

  /* ── V2/V3/V10/V11/V12: prompt-integrity anti-drift anchors ────────── */
  const prompt = fs.readFileSync(path.join(__dirname, "..", "src", "agent", "prompt.ts"), "utf8");
  const marker = (s, label) => assert(prompt.includes(s), label);
  marker("TEST INTEGRITY — ZERO SCOPE DOWNGRADING", "V2 mock-downgrading ban anchored");
  marker("never weaken, mock out, delete, or soften an existing test", "V2 downgrade wording intact");
  marker("NO FABRICATED REPORTS", "V3 fabrication ban anchored");
  marker("PERSISTENT ERROR RULE", "V3 diagnostic-first discipline anchored");
  marker("SCRATCHPAD before every action", "V10 scratchpad law anchored");
  marker("hypothesis:", "V10 hypothesis-verify narration anchored");
  marker("WINDOWS SHELL LAWS", "V11 Windows shell laws anchored");
  marker("CONCURRENCY TEMPLATE", "V12 concurrency template anchored");
  marker("asyncio.gather", "V12 gather-with-parallel-requests anchored");
  marker("TEARDOWN:", "V9 prompt-side teardown instruction anchored");
  /* ── V22/V23: this round's prompt fixes anchored against drift ─────── */
  marker("ZERO-TEST MANDATE", "V22 zero-test mandate anchored (task with no executed tests = incomplete)");
  marker("mirror ONLY the user's language", "V23 language-mirror law anchored (English nudges never flip reply language)");
  marker("IN THE USER'S LANGUAGE", "V23 final-summary language law anchored");

  console.log(bad === 0 ? `\nHARNESS OK — behavioral suite: all ${n} PASS` : `\nHARNESS FAILED — ${bad}/${n} FAIL`);
  process.exit(bad === 0 ? 0 : 1);
})();
