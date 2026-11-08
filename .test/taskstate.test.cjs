/* ROADMAP 1.1 — TASK STATE: the plan tool stores the model's own task state,
 * the anchor is injected into EVERY request (survives compaction), and the
 * sidecar round-trips (server persistence tested live). */
const fs = require("node:fs");
const { Agent } = require("../dist/agent/agent.js");
const { TOOLS } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkUi = () => ({
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {},
});
const cfg = { model: "koboldcpp/gpt-oss-20b-F16", baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 4, nativeTools: false, contextCharLimit: 200_000, permissions: { bash: "allow", write: "allow", edit: "allow" } };

(async () => {
  // (a) the plan tool is ADVERTISED (text protocol listing + native schema)
  assert(TOOLS.some((t) => t.spec.name === "plan"), "taskstate: plan tool registered in TOOLS");

  // (b) a plan call updates the state and echoes the anchor
  {
    const ui = mkUi();
    const g = new Agent({ ...cfg }, ui);
    g.provider = { chatAuto: async (msgs) => { g.__last = msgs; return { content: "تمام، الحالة اتسجلت.", finishReason: "stop" }; } };
    // round 1: model emits a plan call; round 2: final text
    let round = 0;
    g.provider.chatAuto = async (msgs) => {
      round++;
      g.__last = msgs;
      if (round === 1) return { content: '<mtool>\n{"name":"plan","args":{"objective":"Build team tracker","files":"app/main.py: created; tests/test_api.py: test-RED","next_step":"fix the async db fixture","open_issue":"sqlalchemy OperationalError"}}\n</mtool>', finishReason: "stop" };
      return { content: "الحالة اتسجلت وكملت.", finishReason: "stop" };
    };
    await g.run("build it");
    assert(g.taskState !== null && g.taskState.objective === "Build team tracker", "taskstate: plan call stored the state");
    assert(g.taskState.nextStep === "fix the async db fixture", "taskstate: next_step captured");
    // round 2 request carries the anchor
    assert(g.__last.some((m) => m.content.includes("[TASK STATE") && m.content.includes("fix the async db fixture")), "taskstate: anchor injected into the very next request");
  }

  // (c) the anchor SURVIVES compaction: fat history + tiny budget
  {
    const ui = mkUi();
    const g = new Agent({ ...cfg, contextCharLimit: 4000 }, ui);
    g.taskState = { objective: "Build team tracker", files: "app/main.py: created", nextStep: "fix the async db fixture", openIssue: "OperationalError" };
    (g).serverCtxTokens = 16384;
    const hist = [
      { role: "system", content: "system prompt" },
      { role: "user", content: "TASK: build it" },
      { role: "tool", content: "<mresult tool=\"bash\">\n" + "F".repeat(40000) + "\n</mresult>" },
      { role: "assistant", content: "step" },
    ];
    const out = await g.fitToBudget(hist, g.tokenBudget());
    // simulate the run() injection exactly
    const anchor = g.taskStateAnchor();
    out.splice(out[0]?.role === "system" ? 1 : 0, 0, { role: "user", content: anchor });
    assert(out[1].content.includes("[TASK STATE") && out[1].content.includes("fix the async db fixture"), "taskstate: anchor sits right under the system prompt AFTER compaction");
    assert(out.some((m) => m.content.includes("TASK: build it")), "taskstate: pinned task still present beside the anchor");
  }

  // (d) setTaskState/clearTaskState roundtrip + empty-state anchor is ""
  {
    const g = new Agent({ ...cfg }, mkUi());
    assert(g.taskStateAnchor() === "", "taskstate: no state → no anchor (no noise in fresh chats)");
    g.setTaskState({ objective: "x", nextStep: "y" });
    assert(g.taskStateAnchor().includes("OBJECTIVE: x") && g.taskStateAnchor().includes("NEXT STEP: y"), "taskstate: setTaskState builds the anchor");
    g.clearTaskState();
    assert(g.taskState === null && g.taskStateAnchor() === "", "taskstate: clearTaskState wipes it");
  }

  // (e) PLAN GATE: substantial task + write before any plan → blocked ONCE
  // with guidance → plan call → the same write passes (live: the model
  // complies with blocks, not with instructions)
  {
    const ui = mkUi();
    const g = new Agent({ ...cfg }, ui);
    const bigTask = "Build a complete REST API for a library with books, members and loans. Include pytest tests and run them.";
    const realWrite = { spec: TOOLS.find((t) => t.spec.name === "write").spec, run: async () => ({ output: "Created gate-test.txt (1 line)", meta: {} }) };
    g.tools.set("write", realWrite);
    let round = 0;
    g.provider = {
      chatAuto: async () => {
        round++;
        if (round === 1) return { content: '<mtool>\n{"name":"write","args":{"path":"gate-test.txt","content":"x"}}\n</mtool>', finishReason: "stop" };
        if (round === 2) return { content: '<mtool>\n{"name":"plan","args":{"objective":"library API","files":"gate-test.txt: created","next_step":"continue writing files","open_issue":""}}\n</mtool>', finishReason: "stop" };
        if (round === 3) return { content: '<mtool>\n{"name":"write","args":{"path":"gate-test.txt","content":"x"}}\n</mtool>', finishReason: "stop" };
        return { content: "تم.", finishReason: "stop" };
      },
    };
    await g.run(bigTask);
    const toolMsgs = (() => { const h = g.visibleMessages(); return h.filter((m) => m.role === "user" && m.content.includes("<mresult")).map((m) => m.content); })();
    assert(toolMsgs.some((c) => c.includes("PLAN REQUIRED (call blocked)")), "gate: first write BLOCKED with plan guidance");
    assert(g.taskState !== null && g.taskState.objective === "library API", "gate: model then recorded the state via plan");
    assert(toolMsgs.some((c) => c.includes("Created gate-test.txt")), "gate: after plan, the write EXECUTED");
    assert(ui.warns.some((w) => w.includes("plan gate")), "gate: user warned in the Activity panel");
    try { fs.unlinkSync("gate-test.txt"); } catch { /* cwd differs */ }
  }

  console.log(fail === 0 ? `\nTASK STATE TESTS: ${pass} PASS / 0 FAIL` : `\nTASK STATE TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
