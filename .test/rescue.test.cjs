/* ROADMAP 2.4 — cloud rescue (opt-in, advice-mode).
 * Pure builders; never-throw rescuer; honest single-rescue semantics through
 * the real agent; disabled/failure paths keep the honest death. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { buildRescuePrompt, parseRescueAdvice, rescueEnabled, createRescuer } = require("../dist/agent/rescue.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const BASE_CFG = {
  model: "qwen2.5-coder:7b", baseURL: "http://127.0.0.1:9999", apiKey: "", nativeTools: false,
  maxIterations: 12, requestTimeoutMs: 300_000, maxTokens: null, contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" }, autoSession: false, workspace: "",
};
const mkUi = () => ({
  streams: [], assistantStreamStart() { const s = { onDelta() {}, end() {} }; this.streams.push(s); return s; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); },
  approveTool: async () => true, renderMarkdown() {}, roundStart() {}, assistantRound() {}, thinkingDelta() {},
});

(async () => {
  /* 1) buildRescuePrompt: compact, capped, contains everything + the contract */
  {
    const p = buildRescuePrompt({
      task: "build the login page".padEnd(2000, "x").slice(0, 2000),
      taskState: "objective: login | next: fix 401 | issue: token undefined",
      symptom: "3 empty replies",
      recentErrors: ["ERROR: token is undefined".padEnd(400, "y"), "protocol bounce tail"],
    });
    assert(p.includes("TASK: build the login page") && p.includes("SYMPTOM: 3 empty replies"), "prompt: task + symptom present");
    assert(p.includes("token is undefined") && p.includes("protocol bounce tail"), "prompt: recent errors present");
    assert(p.includes("max 80 words") && p.includes("GIVE-UP:"), "prompt: directive contract + honest opt-out");
    assert(!p.includes("y".repeat(400)), "prompt: error lines capped at 300");
    assert(p.length < 3000, "prompt: stays compact");
  }

  /* 2) parseRescueAdvice: fence strip + cap */
  {
    assert(parseRescueAdvice("```text\ndo X now\n```") === "do X now", "advice: fences stripped");
    const long = parseRescueAdvice("a".repeat(2000));
    assert(long.length === 800, "advice: capped at 800");
  }

  /* 3) rescueEnabled: full config only */
  {
    assert(rescueEnabled(BASE_CFG) === false, "enabled: off when fallback absent");
    assert(rescueEnabled({ ...BASE_CFG, fallback: { enabled: true } }) === false, "enabled: off when fields missing");
    assert(
      rescueEnabled({ ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "m" } }) === true,
      "enabled: on only with every field",
    );
  }

  /* 4) createRescuer: scripted provider (swappable property); error → null */
  {
    const r1 = createRescuer({ ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "cloud-m" } });
    r1.provider = { chat: async () => ({ content: "Check the auth middleware import order.", finishReason: "stop" }) };
    const advice = await r1.rescue({ task: "t", taskState: "", symptom: "s", recentErrors: [] });
    assert(advice === "Check the auth middleware import order.", "rescuer: scripted provider honored");

    const r2 = createRescuer({ ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "cloud-m" } });
    r2.provider = { chat: async () => { throw new Error("network down"); } };
    const none = await r2.rescue({ task: "t", taskState: "", symptom: "s", recentErrors: [] });
    assert(none === null, "rescuer: provider error → null, never throws");

    const r3 = createRescuer({ ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "cloud-m" } });
    r3.provider = { chat: async () => ({ content: "GIVE-UP: the task text is contradictory", finishReason: "stop" }) };
    const giveUp = await r3.rescue({ task: "t", taskState: "", symptom: "s", recentErrors: [] });
    assert(giveUp !== null && giveUp.startsWith("GIVE-UP:"), "rescuer: GIVE-UP verdict passes through (agent decides)");
  }

  /* 5) Through the REAL agent: empty → rescue → the model ACTS (real tool)
   *    and the turn COMPLETES honestly (anti-fabrication guard satisfied) */
  {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-rescue-"));
    setWorkspace(cwd);
    const cfg = { ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "cloud-m" } };
    const ui = mkUi();
    const agent = new Agent(cfg, ui);
    let rounds = 0, cloudCalls = 0;
    const call = (name, args) => ({ content: `<mtool>\n${JSON.stringify({ name, args })}\n</mtool>`, finishReason: "stop" });
    agent.provider = {
      chatAuto: async () => {
        rounds++;
        // DEEP AUDIT P2-11/P1-1 (2026-11-04): empty rounds now take the
        // continuation-nudge path FIRST (2 nudges) — the cloud rescue fires
        // only once the nudge budget is exhausted (round 3).
        if (rounds <= 3) return { content: "", finishReason: "stop" }; // the E10 disease, sustained
        if (rounds === 4) return call("bash", { command: "echo rescued-ok" }); // acts on the directive
        return { content: "Done: the command printed rescued-ok and the task is verified.", finishReason: "stop" };
      },
    };
    agent.rescuer = { rescue: async () => { cloudCalls++; return "RESCUE-DIRECTIVE: run the verification command now, then report its real output."; } };
    await agent.run("a task that dies empty");
    const h = agent.visibleMessages();
    assert(cloudCalls === 1, "rescue: exactly ONE cloud call per turn");
    assert(h.some((m) => m.role === "user" && m.content.includes("[cloud rescue")), "rescue: directive injected as bracketed note");
    assert(ui.warns.some((w) => w.includes("cloud rescue used") && w.includes("cloud-m")), "rescue: attribution warn with the cloud model name");
    assert(h.some((m) => m.role === "user" && m.content.includes("rescued-ok")), "rescue: the post-rescue tool actually executed");
    assert(agent.turnOutcome === "completed", "rescue: turn COMPLETED after acting on the directive");
    fs.rmSync(cwd, { recursive: true, force: true });
  }

  /* 6) Rescue is once-per-turn: a second death stays honest (no 2nd call) */
  {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-rescue2-"));
    setWorkspace(cwd);
    const cfg = { ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "cloud-m" } };
    const ui = mkUi();
    const agent = new Agent(cfg, ui);
    let cloudCalls = 0;
    agent.provider = { chatAuto: async () => ({ content: "", finishReason: "stop" }) }; // empty forever
    agent.rescuer = { rescue: async () => { cloudCalls++; return "RESCUE-DIRECTIVE: try again differently"; } };
    await agent.run("dies empty twice over");
    assert(cloudCalls === 1, "rescue-once: still exactly one cloud call");
    assert(agent.turnOutcome === "empty-response", "rescue-once: second death honest (empty-response)");
    fs.rmSync(cwd, { recursive: true, force: true });
  }

  /* 7) fallback OFF → gate refuses before the rescuer, honest death unchanged */
  {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-rescue3-"));
    setWorkspace(cwd);
    const ui = mkUi();
    const agent = new Agent({ ...BASE_CFG }, ui); // no fallback
    let cloudCalls = 0;
    agent.provider = { chatAuto: async () => ({ content: "", finishReason: "stop" }) };
    agent.rescuer = { rescue: async () => { cloudCalls++; return "X"; } };
    await agent.run("off by default");
    assert(cloudCalls === 0, "off: rescuer never touched");
    assert(agent.turnOutcome === "empty-response", "off: honest death unchanged");
    assert(!ui.warns.some((w) => w.includes("cloud rescue used")), "off: no attribution warn");
    fs.rmSync(cwd, { recursive: true, force: true });
  }

  /* 8) Rescue failure (rescuer → null) → honest death, turn unharmed */
  {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-rescue4-"));
    setWorkspace(cwd);
    const cfg = { ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "cloud-m" } };
    const ui = mkUi();
    const agent = new Agent(cfg, ui);
    agent.provider = { chatAuto: async () => ({ content: "", finishReason: "stop" }) };
    agent.rescuer = { rescue: async () => null }; // network-fail path
    await agent.run("cloud is down");
    assert(agent.turnOutcome === "empty-response", "failure: honest death preserved");
    assert(!ui.warns.some((w) => w.includes("cloud rescue used")), "failure: no false attribution");
    fs.rmSync(cwd, { recursive: true, force: true });
  }

  console.log(fail === 0 ? `\nRESCUE TESTS: ${pass} PASS / 0 FAIL` : `\nRESCUE TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
