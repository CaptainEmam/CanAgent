/* Deep RCA (2026-11-22 webpage-canagent) regression tests:
 *  1. String-aware isTruncatedJson & extractToolCalls detect truncated CSS/HTML/JS
 *     writes containing many `{}` braces inside `"content"` (previous regex failed).
 *  2. Truncated write with `"content"` before `"path"` still detected.
 *  3. Complete-but-broken JSON is NOT misclassified as truncated.
 *  4. MalformedGuard.observeBroken bigWriteIntent actually fires (was dead code
 *     because junkSample was clipped to 300 chars before checking > 900).
 *  5. write tool with optional append=true appends cleanly, preserves diffs &
 *     security containment, and leaves default overwrite behavior untouched.
 *  6. Full Agent turn recovers from a 18 KB maxTokens-cut HTML+CSS write in 1
 *     round without bloating this.history or misdiagnosing as malformed protocol,
 *     and terminates cleanly if a stubborn model truncates 4x in a row. */
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { extractToolCalls, isTruncatedJson, callSignature } = require("../dist/agent/toolparse.js");
const { MalformedGuard } = require("../dist/agent/guards.js");
const { Agent } = require("../dist/agent/agent.js");
const { TOOLS } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const ROOT = path.join(__dirname, "..");
const WS = path.join(ROOT, ".test", ".e2e-workspace", "trunc-rca-ws");
fs.rmSync(WS, { recursive: true, force: true });
fs.mkdirSync(WS, { recursive: true });

(async () => {
  /* ── 1. String-aware truncation detection with CSS/JS braces inside content ── */
  {
    const cssChunk = ".hero { display: flex; } .card { padding: 1rem; } .cta::before { content: ''; top:".repeat(60);
    const body = `{"name":"write","args":{"path":"C:\\\\Users\\\\Test\\\\index.html","content":"<!DOCTYPE html><style>${cssChunk}`;
    assert(isTruncatedJson(body) === true, "isTruncatedJson detects mid-string cutoff despite 100+ CSS `}` braces");
    const calls = extractToolCalls(`→ writing page...\n\n<mtool>\n${body}`);
    assert(calls.length === 1, "extractToolCalls returns 1 truncated call for unclosed CSS/HTML write");
    assert(calls[0].name === "write", "truncated call name is write");
    assert(calls[0].args.__truncated === true, "truncated call carries __truncated=true");
    assert(calls[0].args.path === "C:\\Users\\Test\\index.html", "Windows path unescaped cleanly");
    assert(typeof calls[0].args.__rawChars === "number" && calls[0].args.__rawChars > 4000, "__rawChars records real byte size");
  }

  /* ── 2. Content-before-path truncation ── */
  {
    const body = `{"name":"write","args":{"content":"body { margin: 0; } .x { color: red; }`;
    const calls = extractToolCalls(`<mtool>\n${body}`);
    assert(calls.length === 1 && calls[0].args.__truncated === true, "content-before-path truncated write still detected");
  }

  /* ── 3. Complete-but-broken JSON is NOT misclassified as truncated ── */
  {
    const brokenComplete = `{"name":"write","args":{"path":"a.txt","content":"ok"}} GARBAGE { broken }`;
    assert(isTruncatedJson(brokenComplete) === false, "complete closed JSON with trailing syntax junk is NOT truncated");
  }

  /* ── 4. MalformedGuard bigWriteIntent is ALIVE (was dead code: 300 > 900) ── */
  {
    const mg = new MalformedGuard();
    const bigBroken = `{"name":"write","args":{"path":"app/page.html","content":"` + "x".repeat(2500) + `"} broken }`;
    const v = mg.observeBroken([bigBroken], bigBroken, false);
    assert(v.inject && v.inject.includes("TOO LARGE"), "MalformedGuard bigWriteIntent fires on >900-char broken write");
    assert(v.inject && v.inject.includes('"append": true'), "MalformedGuard bigWriteIntent teaches append=true & file splitting");
    assert(v.warn && v.warn.includes("large write"), "MalformedGuard emits honest large-write warning");
  }

  /* ── 5. write tool optional append=true + security + signature ── */
  {
    const writeTool = TOOLS.find((t) => t.spec.name === "write");
    assert(Boolean(writeTool), "write tool found");
    assert(/\boptional\b/i.test(writeTool.spec.parameters.append || ""), "write.append parameter marked Optional in spec");
    const ctx = { cwd: WS, requestApproval: async () => true };
    const r1 = await writeTool.run({ path: "landing.html", content: "line1\nline2\n" }, ctx);
    assert(r1.output.includes("Created landing.html"), "initial write creates file");
    const r2 = await writeTool.run({ path: "landing.html", content: "line3\nline4\n", append: true }, ctx);
    assert(r2.output.includes("Appended to landing.html"), "write(append=true) reports Appended");
    assert(r2.output.includes("+2 −0"), "write(append=true) reports accurate +2 -0 diff");
    const disk = fs.readFileSync(path.join(WS, "landing.html"), "utf8");
    assert(disk === "line1\nline2\nline3\nline4\n", "appended file content matches exact concatenation");

    // Default overwrite still replaces entire file
    const r3 = await writeTool.run({ path: "landing.html", content: "fresh\n" }, ctx);
    assert(r3.output.includes("Overwrote landing.html"), "default write still overwrites");
    assert(fs.readFileSync(path.join(WS, "landing.html"), "utf8") === "fresh\n", "default write replaced content");

    // Security containment still enforced on append=true
    let blocked = false;
    try { await writeTool.run({ path: "../../escape.txt", content: "bad", append: true }, ctx); }
    catch { blocked = true; }
    assert(blocked, "write(append=true) still blocks workspace escape");

    // callSignature distinguishes overwrite vs append
    const s1 = callSignature({ name: "write", args: { path: "a.txt", content: "x" } });
    const s2 = callSignature({ name: "write", args: { path: "a.txt", content: "x", append: true } });
    assert(s1 !== s2, "callSignature distinguishes write overwrite vs append");
  }

  /* ── 6. Full Agent loop: recovery from maxTokens-cut HTML+CSS write + history hygiene ── */
  {
    let reqCount = 0;
    const seenPromptLens = [];
    const mockSrv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url.endsWith("/chat/completions")) {
          reqCount++;
          seenPromptLens.push(body.length);
          let reply = "";
          let finishReason = "stop";
          if (reqCount === 1) {
            // Simulate exact webpage-canagent failure: 18 KB HTML+CSS cut at finish_reason="length"
            const giantCss = ".sec { padding: 2rem; background: #111; } ".repeat(450);
            reply = `→ Creating index.html...\n\n<mtool>\n{"name":"write","args":{"path":"index.html","content":"<!DOCTYPE html><style>${giantCss}`;
            finishReason = "length";
          } else if (reqCount === 2) {
            // Model reacts to split feedback: writes chunk 1 + appends chunk 2
            reply = `→ Splitting into chunks...\n\n<mtool>\n{"name":"write","args":{"path":"index.html","content":"<!DOCTYPE html>\\n<html>\\n<body><h1>CanAgent</h1>\\n"}}\n</mtool>\n<mtool>\n{"name":"write","args":{"path":"index.html","content":"<p>Ready</p></body>\\n</html>\\n","append":true}}\n</mtool>`;
          } else {
            reply = "Done — index.html created cleanly in two chunks.";
          }
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(404); res.end();
      });
    });
    const port = await new Promise((r) => mockSrv.listen(0, "127.0.0.1", () => r(mockSrv.address().port)));
    const warns = [];
    const toolErrors = [];
    const ui = {
      assistantStreamStart: () => ({ write() {}, end() {} }),
      toolStarted() {}, toolDone() {},
      toolError(name, err) { toolErrors.push(`${name}: ${err}`); },
      toolStatus() {},
      warn(m) { warns.push(m); },
      approveTool: async () => true,
      renderMarkdown() {},
    };
    const origCwd = process.cwd();
    const { setWorkspace } = require("../dist/runtime.js");
    setWorkspace(WS);
    try {
      const a = new Agent({
        model: "qwen3-test",
        baseURL: `http://127.0.0.1:${port}/v1`,
        apiKey: "test",
        maxIterations: 10,
        requestTimeoutMs: 30_000,
        maxTokens: 6144,
        contextCharLimit: 65000,
        permissions: { bash: "allow", write: "allow", edit: "allow" },
        autoSession: false,
        workspace: WS,
      }, ui);
      await a.run("Create index.html");
      const finalHtml = fs.readFileSync(path.join(WS, "index.html"), "utf8");
      assert(finalHtml.includes("<h1>CanAgent</h1>") && finalHtml.includes("<p>Ready</p>"), "Agent recovered from 18KB cutoff and wrote complete file via chunked append");
      assert(!warns.some((w) => /malformed tool call/i.test(w)), "Never falsely blamed 'malformed tool call' for maxTokens cutoff");
      assert(toolErrors.some((e) => /truncated by maxTokens/i.test(e)), "Surfaced honest maxTokens truncation error");
      // History hygiene check: the 18KB broken corpse must NOT be in history,
      // AND NO synthetic `[truncated` stub may ever appear inside role:"assistant"!
      const hist = a.visibleMessages();
      const assistantMsgs = hist.filter((m) => m.role === "assistant").map((m) => String(m.content || ""));
      const maxAssistantLen = Math.max(...assistantMsgs.map((c) => c.length));
      assert(maxAssistantLen < 1200, `History stayed lean (max assistant msg = ${maxAssistantLen} chars, NOT 18,000+)`);
      assert(!assistantMsgs.some((c) => c.includes("[truncated")), "Zero synthetic '[truncated' stubs inside role:assistant (imitation-proof)");
      const protoMsg = hist.find((m) => m.role === "user" && String(m.content || "").includes("CUT OFF mid-string"));
      assert(Boolean(protoMsg && String(protoMsg.content).includes('"append": true')), "Model received explicit split + append=true guidance");
    } finally {
      setWorkspace(origCwd);
      mockSrv.close();
    }
  }

  /* ── 7b. GLM Mixed Round (5 closed writes + 1 trailing truncated write):
   *  preserves closed blocks, strips ONLY trailing unclosed <mtool>, NEVER injects
   *  synthetic stub into role:assistant, and collapses 3+ held text notices into ONE. ── */
  {
    let reqCount = 0;
    const mockSrv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        reqCount++;
        let reply = "All done.";
        let finishReason = "stop";
        if (reqCount === 1) {
          const mkWrite = (f) => `<mtool>\n{"name":"write","args":{"path":"${f}","content":"x=1\\n"}}\n</mtool>`;
          reply =
            `→ Creating files…\n` +
            mkWrite("a.py") + "\n" +
            mkWrite("b.py") + "\n" +
            mkWrite("c.py") + "\n" +
            mkWrite("d.py") + "\n" +
            mkWrite("e.py") + "\n" +
            `<mtool>\n{"name":"write","args":{"path":"f.py","content":"` + "y=2\\n".repeat(400);
          finishReason = "length";
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    const port = await new Promise((r) => mockSrv.listen(0, "127.0.0.1", () => r(mockSrv.address().port)));
    const ui = {
      assistantStreamStart: () => ({ write() {}, end() {} }),
      toolStarted() {}, toolDone() {}, toolError() {}, toolStatus() {},
      warn() {}, approveTool: async () => true, renderMarkdown() {},
    };
    const origCwd = process.cwd();
    const { setWorkspace } = require("../dist/runtime.js");
    setWorkspace(WS);
    try {
      const a = new Agent({
        model: "GLM-4.7-Flash-UD-Q4_K_XL",
        baseURL: `http://127.0.0.1:${port}/v1`,
        apiKey: "test",
        maxIterations: 6,
        requestTimeoutMs: 30_000,
        maxTokens: 6144,
        contextCharLimit: 65000,
        permissions: { bash: "allow", write: "allow", edit: "allow" },
        autoSession: false,
        workspace: WS,
      }, ui);
      await a.run("Create small project");
      const hist = a.visibleMessages();
      const firstAsst = hist.find((m) => m.role === "assistant");
      const asstText = String(firstAsst?.content || "");
      assert(asstText.includes('"path":"a.py"') && asstText.includes('"path":"b.py"'), "Mixed round kept valid closed <mtool> blocks intact");
      assert(!asstText.includes('"path":"f.py"'), "Mixed round stripped trailing unclosed <mtool> tail cleanly");
      assert(!asstText.includes("[truncated"), "Mixed round NEVER injected synthetic '[truncated' stub into assistant history");
      const batchMsgs = hist.filter((m) => m.role === "user" && String(m.content || "").includes("[batching law]"));
      assert(batchMsgs.length === 1, `Collapsed 3+ held text-protocol notices into ONE concise <mresult> (got ${batchMsgs.length})`);
      assert(String(batchMsgs[0]?.content || "").includes("NONE of these files were created or modified yet"), "Collapsed batch notice explicitly states files were NOT created yet");
    } finally {
      setWorkspace(origCwd);
      mockSrv.close();
    }
  }

  /* ── 7. Bounded cap: 4 consecutive truncated writes stop cleanly (no infinite loop) ── */
  {
    let reqCount = 0;
    const mockSrv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        reqCount++;
        const giantCss = ".box { width: 100%; } ".repeat(200);
        const reply = `<mtool>\n{"name":"write","args":{"path":"stubborn.html","content":"<style>${giantCss}`;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    const port = await new Promise((r) => mockSrv.listen(0, "127.0.0.1", () => r(mockSrv.address().port)));
    const warns = [];
    const ui = {
      assistantStreamStart: () => ({ write() {}, end() {} }),
      toolStarted() {}, toolDone() {}, toolError() {}, toolStatus() {},
      warn(m) { warns.push(m); },
      approveTool: async () => true,
      renderMarkdown() {},
    };
    const origCwd = process.cwd();
    const { setWorkspace } = require("../dist/runtime.js");
    setWorkspace(WS);
    try {
      const a = new Agent({
        model: "qwen3-test",
        baseURL: `http://127.0.0.1:${port}/v1`,
        apiKey: "test",
        maxIterations: 12,
        requestTimeoutMs: 30_000,
        maxTokens: 6144,
        contextCharLimit: 65000,
        permissions: { bash: "allow", write: "allow", edit: "allow" },
        autoSession: false,
        workspace: WS,
      }, ui);
      await a.run("Create stubborn.html");
      assert(reqCount === 4, `Stubborn consecutive truncations capped cleanly at 4 rounds (got ${reqCount})`);
      assert(a.turnOutcome === "protocol-collapsed", "Turn outcome honestly marked protocol-collapsed");
      assert(warns.some((w) => /4 consecutive tool calls truncated by maxTokens/i.test(w)), "Honest maxTokens cap warning emitted");
    } finally {
      setWorkspace(origCwd);
      mockSrv.close();
    }
  }

  fs.rmSync(WS, { recursive: true, force: true });
  console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  fs.rmSync(WS, { recursive: true, force: true });
  process.exit(1);
});
