/* ROADMAP 2.3 — read-only subagent (explore tool).
 * Mini-loop: scripted provider + real read-only tools; read-only enforcement;
 * both protocols; budget/abort honesty; ctx wiring; plan-mode allowance. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createSubagent } = require("../dist/agent/subagent.js");
const { extractToolCalls, parseOneTool } = require("../dist/agent/toolparse.js");
const { exploreTool } = require("../dist/tools/index.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const BASE_CFG = {
  model: "gpt-oss-20b-F16", baseURL: "http://127.0.0.1:9999", apiKey: "",
  maxIterations: 6, requestTimeoutMs: 300_000, maxTokens: null, contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" }, autoSession: false, workspace: "",
};
const mkUi = () => ({
  streams: [], assistantStreamStart() { const s = { onDelta() {}, end() {} }; this.streams.push(s); return s; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); },
  approveTool: async () => true, renderMarkdown() {}, roundStart() {}, assistantRound() {}, thinkingDelta() {},
});

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-sub-"));
  setWorkspace(cwd);
  fs.writeFileSync(path.join(cwd, "a.txt"), "alpha beta gamma\n", "utf8");
  fs.mkdirSync(path.join(cwd, "sub"));
  fs.writeFileSync(path.join(cwd, "sub", "b.txt"), "delta in sub\n", "utf8");

  /* 1) NATIVE mini-loop: real read tool executed, tool result fed back as
   *    role:"tool", final content becomes the summary */
  {
    const sub = createSubagent({ cfg: { ...BASE_CFG, nativeTools: true }, task: "what is in a.txt?", cwd });
    let calls = 0;
    let seenMessages = null;
    sub.provider = {
      chatTools: async (msgs) => {
        calls++;
        seenMessages = msgs;
        if (calls === 1) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c1", name: "read", args: { path: "a.txt" } }] };
        return { content: "SUMMARY: a.txt contains alpha beta gamma", finishReason: "stop" };
      },
    };
    const r = await sub.run();
    assert(r.summary.includes("SUMMARY: a.txt contains") && r.aborted === false, "sub: native loop returns final content as summary");
    assert(r.rounds === 2, "sub: rounds counted");
    const toolMsg = seenMessages.find((m) => m.role === "tool" && m.tool_call_id === "c1");
    assert(toolMsg && toolMsg.content.includes("alpha beta gamma"), "sub: real tool result fed back (role:tool, right id)");
  }

  /* 2) READ-ONLY enforcement: a confused write call is refused, disk untouched */
  {
    const sub = createSubagent({ cfg: { ...BASE_CFG, nativeTools: true }, task: "try to write", cwd });
    let calls = 0;
    let refusal = "";
    sub.provider = {
      chatTools: async (msgs) => {
        calls++;
        if (calls === 1) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "w1", name: "write", args: { path: "evil.txt", content: "nope" } }] };
        refusal = (msgs.find((m) => m.role === "tool" && m.tool_call_id === "w1") || {}).content || "";
        return { content: "gave up", finishReason: "stop" };
      },
    };
    const r = await sub.run();
    assert(refusal.includes("subagent is read-only") && refusal.includes("write"), "sub: write refused with read-only contract");
    assert(!fs.existsSync(path.join(cwd, "evil.txt")), "sub: refused write NEVER touched the disk");
    assert(r.summary.includes("gave up"), "sub: loop continued after refusal");
  }

  /* 3) TEXT protocol: <mtool> block parsed (toolparse) and executed */
  {
    const sub = createSubagent({ cfg: { ...BASE_CFG, nativeTools: false }, task: "text proto", cwd });
    let calls = 0;
    let userResult = "";
    sub.provider = {
      chatAuto: async (msgs) => {
        calls++;
        if (calls === 1) return { content: `<mtool>\n{"name":"read","args":{"path":"a.txt"}}\n</mtool>`, finishReason: "stop" };
        userResult = (msgs.find((m) => m.role === "user" && m.content.includes("<mresult")) || {}).content || "";
        return { content: "text-protocol summary done", finishReason: "stop" };
      },
    };
    const r = await sub.run();
    assert(userResult.includes("alpha beta gamma") && userResult.includes('tool="read"'), "sub: text protocol — mresult fed back");
    assert(r.summary.includes("text-protocol summary"), "sub: text protocol loop completes");
  }

  /* 4) Budget exhaustion → honest partial marker */
  {
    const sub = createSubagent({ cfg: { ...BASE_CFG, nativeTools: true }, task: "loop forever", cwd, maxRounds: 3 });
    sub.provider = {
      chatTools: async () => ({ content: "", finishReason: "tool_calls", toolCalls: [{ id: "x", name: "read", args: { path: "a.txt" } }] }),
    };
    const r = await sub.run();
    assert(r.rounds === 3 && r.summary.includes("[subagent budget exhausted — partial findings]"), "sub: budget exhaustion is honest");
  }

  /* 5) Pre-aborted signal → immediate honest partial */
  {
    const ctl = new AbortController();
    ctl.abort();
    const sub = createSubagent({ cfg: { ...BASE_CFG, nativeTools: true }, task: "never runs", cwd, signal: ctl.signal });
    let providerTouched = false;
    sub.provider = { chatTools: async () => { providerTouched = true; return { content: "", finishReason: "stop" }; } };
    const r = await sub.run();
    assert(r.aborted === true && r.summary.includes("[subagent aborted]") && !providerTouched, "sub: pre-aborted signal short-circuits");
  }

  /* 6) toolparse regression (moved verbatim — behavior must be identical) */
  {
    const calls = extractToolCalls('<mtool>{"name":"read","args":{"path":"x.py"}}</mtool>');
    assert(calls.length === 1 && calls[0].name === "read" && calls[0].args.path === "x.py", "toolparse: well-formed block");
    const fixed = parseOneTool('{"name":"read","args":{"path":"x.py"}}}');
    assert(fixed && fixed.name === "read" && fixed.args.path === "x.py", "toolparse: extra-brace repair intact");
  }

  /* 7) explore tool via ctx: wired → summary + meta; unwired → clear error */
  {
    const r = await exploreTool.run(
      { task: "find tests" },
      { cwd, approve: async () => true, explore: async (t, status) => { status("looking…"); assert(t === "find tests", "explore: task passed verbatim"); return { summary: "FOUND: 1 test file", rounds: 2, aborted: false }; } },
    );
    assert(r.output === "FOUND: 1 test file" && r.meta.rounds === 2, "explore: ctx wiring returns summary + meta");
    let threw = "";
    try { await exploreTool.run({ task: "x" }, { cwd, approve: async () => true }); } catch (e) { threw = e.message; }
    assert(threw.includes("not wired"), "explore: unwired ctx fails with a clear error");
  }

  /* 8) Through the REAL main agent (native): explore call → sub summary lands
   *    as a tool result, tool-done meta carries subagent rounds, turn continues */
  {
    const ui = mkUi();
    const dones = [];
    ui.toolDone = (name, args, truncated, meta) => dones.push({ name, meta });
    const agent = new Agent({ ...BASE_CFG }, ui);
    agent.nativeTools = true;
    let mainCalls = 0;
    agent.provider = {
      chatTools: async () => {
        mainCalls++;
        if (mainCalls === 1) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "e1", name: "explore", args: { task: "map the tests" } }] };
        return { content: "final: mapping done", finishReason: "stop" };
      },
    };
    agent.spawnSubagent = async () => ({ summary: "SUB-SUMMARY: one test file found", rounds: 3, aborted: false });
    await agent.run("delegate an exploration");
    const h = agent.visibleMessages();
    assert(h.some((m) => m.role === "tool" && m.content.includes("SUB-SUMMARY")), "agent: sub summary reaches the model as tool result");
    assert(dones.some((d) => d.name === "explore" && d.meta && d.meta.rounds === 3), "agent: tool-done meta carries subagent rounds (UI/telemetry)");
    assert(h.some((m) => m.role === "assistant" && m.content.includes("final: mapping done")), "agent: turn continued to final reply");
  }

  /* 9) PLAN MODE: explore is read-only → allowed while writes stay blocked
   *    (gemma-family model → text protocol, exactly like planmode.test.cjs) */
  {
    const ui = mkUi();
    const agent = new Agent({ ...BASE_CFG, model: "qwen2.5-coder:7b", nativeTools: false }, ui);
    agent.setMode("plan");
    let r = 0;
    agent.provider = {
      chatAuto: async () => {
        r++;
        if (r === 1) return { content: `<mtool>\n${JSON.stringify({ name: "explore", args: { task: "scan" } })}\n</mtool>`, finishReason: "stop" };
        return { content: "plan-mode exploration ok", finishReason: "stop" };
      },
    };
    agent.spawnSubagent = async () => ({ summary: "PLAN-SUB ok", rounds: 1, aborted: false });
    await agent.run("explore in plan mode");
    const h = agent.visibleMessages();
    assert(h.some((m) => m.role === "user" && m.content.includes("PLAN-SUB ok")), "planmode: explore allowed in plan mode (read-only)");
  }

  /* 10) REVIEWER SUBAGENT: salvages Qwen XML <tool_call> drift instead of
   *     leaking raw XML as final verdict, AND receives recentDiffs in non-git workspaces */
  {
    const { createReviewerSubagent } = require("../dist/agent/subagent.js");
    const rev = createReviewerSubagent({
      cfg: { ...BASE_CFG, nativeTools: true },
      focus: "check product images in index.html",
      cwd,
      changedFiles: ["a.txt"],
      recentDiffs: ["--- index.html (edit) ---\n+1608: <img src=\"x\" style=\"display:none\"></img>"],
    });
    let r = 0;
    let sawDiffInPrompt = false;
    let sawToolReadResult = false;
    rev.provider = {
      chatTools: async (msgs) => {
        r++;
        if (r === 1) {
          const u = msgs.find((m) => m.role === "user")?.content || "";
          sawDiffInPrompt = u.includes("style=\"display:none\"");
          // Simulate Qwen3.6 leaking raw XML <tool_call> in content with empty toolCalls
          return {
            content: 'Let me inspect a.txt:\n<tool_call>\n<function=read>\n<parameter=path>a.txt</parameter>\n</function>\n</tool_call>',
            finishReason: "stop",
            toolCalls: [],
          };
        }
        const toolMsg = msgs.find((m) => m.role === "tool");
        sawToolReadResult = Boolean(toolMsg && String(toolMsg.content).includes("alpha beta gamma"));
        return { content: "ISSUES FOUND: index.html:1608 accidental display:none and invalid </img>", finishReason: "stop", toolCalls: [] };
      },
    };
    const res = await rev.run();
    assert(sawDiffInPrompt, "reviewer: non-git workspace receives recentDiffs directly in prompt");
    assert(sawToolReadResult, "reviewer: salvaged Qwen <tool_call> XML and executed read tool");
    assert(!res.summary.includes("<tool_call>") && res.summary.includes("ISSUES FOUND"), `reviewer: returned clean verdict instead of raw XML (got: ${res.summary})`);
  }

  fs.rmSync(cwd, { recursive: true, force: true });
  console.log(fail === 0 ? `\nSUBAGENT TESTS: ${pass} PASS / 0 FAIL` : `\nSUBAGENT TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
