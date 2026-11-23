/* F1 regression (production hardening 2026-11-11): workflow subagents ride
 * the SAME permission gates as the main loop. The old execCall built a ctx
 * with `approve: async () => true` and NEVER consulted spec.needsPermission —
 * one workflow-script approval was blanket consent for every bash/write/edit
 * its subagents issued, even under permissions.bash = "ask".
 *
 * Proven here, against dist/ with a SCRIPTED provider (workflow.test.cjs
 * pattern, one process per file so the engine singleton is fresh):
 *   1. NO gate wired          → mutating write DENIED, file never created
 *   2. gate allow             → write executes, gate saw the exact args
 *   3. gate deny              → write denied, denial reaches the subagent
 *   4. classifier escalation  → rides the gate WITH the reason, approval runs it
 *   5. classifier escalation  → gate refusal keeps the bashguard BLOCK verdict
 *   6. gate deny-all          → read-only tools are NOT gated (list still runs) */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { workflowEngine } = require("../dist/workflow/engine.js");
const { compileWorkflow } = require("../dist/workflow/compile.js");
const { FACADE_DTS } = require("../dist/workflow/facade.js");
const { TOOLS } = require("../dist/tools/index.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-wf-gate-"));
const cfg = {
  model: "fake-model", baseURL: "http://127.0.0.1:1", apiKey: "k", nativeTools: false,
  maxIterations: 10, requestTimeoutMs: 30000, maxTokens: null,
  contextCharLimit: 100000,
  permissions: { bash: "allow", write: "allow", edit: "allow", browser: "allow", computer: "allow", workflow: "allow" },
  plugins: { enabled: false },
};

workflowEngine.configure({
  tools: TOOLS,
  getCfg: () => cfg,
  getCwd: () => TMP,
  emit: () => {},
  stateDir: path.join(TMP, "wf-state"),
});

/** Scripted provider: `replies` are the subagent's turns (text protocol).
 *  Captures the LAST messages array so tests can assert on what the
 *  subagent was actually told (denials must reach it). */
function makeScriptedProvider(replies) {
  const state = { i: 0, lastMessages: null };
  return {
    state,
    chatAuto: async (messages) => {
      state.lastMessages = messages;
      const reply = replies[Math.min(state.i++, replies.length - 1)] ?? "{}";
      return { content: reply, finishReason: "stop", reasoning: "" };
    },
    chatTools: async (messages) => {
      state.lastMessages = messages;
      const reply = replies[Math.min(state.i++, replies.length - 1)] ?? "{}";
      return { content: reply, finishReason: "stop", reasoning: "", toolCalls: [] };
    },
  };
}

const toolCall = (name, args) =>
  "<mtool>\n" + JSON.stringify({ name, args }) + "\n</mtool>";

const SCRIPT = ['phase("gate");', 'const a = agent("worker");', 'const r = await a.ask("Do the step.");', "return { r };"].join("\n");

async function runScenario(name) {
  // makeProvider is configured BY THE CALLER (scenario-specific replies)
  const c = compileWorkflow(SCRIPT, { facadeDts: FACADE_DTS });
  if (!c.js) throw new Error(name + ": script did not compile: " + JSON.stringify(c.diagnostics));
  const created = await workflowEngine.create({ name, script: SCRIPT });
  if (!created.ok) throw new Error(name + ": create failed");
  const t0 = Date.now();
  for (;;) {
    const s = workflowEngine.snapshot(created.runId);
    if (s && ["completed", "errored", "stopped"].includes(s.status)) return s;
    if (Date.now() - t0 > 60_000) throw new Error(name + ": run did not settle");
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Inspect ONLY the subagent's newest message — after a tool round that is
 *  the tool RESULT (<mresult>/tool role). Searching the whole transcript
 *  would false-match the system prompt (it now teaches the denial wording). */
const lastMessageSays = (provider, needle) => {
  const msgs = provider.state.lastMessages || [];
  const last = msgs[msgs.length - 1];
  return JSON.stringify(last || {}).includes(needle);
};

(async () => {
  let fails = 0;
  const check = (c, n) => { if (!c) fails++; assert(c, n); };

  /* ── 1. NO gate wired → mutating write DENIED (the old hole) ── */
  {
    const p = makeScriptedProvider([
      toolCall("write", { path: "f-deny.txt", content: "should never land" }),
      "done",
    ]);
    workflowEngine.configure({ makeProvider: () => p });
    const s = await runScenario("gate-default-deny");
    void s;
    check(!fs.existsSync(path.join(TMP, "f-deny.txt")), "no-gate: write was NOT executed (file absent)");
    check(lastMessageSays(p, "permission denied"), "no-gate: denial reached the subagent as tool output");
  }

  /* ── 2. gate allow → write executes; gate saw the exact call ── */
  {
    const seen = [];
    workflowEngine.configure({
      permissionGate: async (req) => { seen.push(req); return true; },
    });
    const p = makeScriptedProvider([
      toolCall("write", { path: "f-allow.txt", content: "approved write" }),
      "done",
    ]);
    workflowEngine.configure({ makeProvider: () => p });
    await runScenario("gate-allow");
    check(fs.existsSync(path.join(TMP, "f-allow.txt")), "gate-allow: write executed (file created)");
    check(seen.length === 1 && seen[0].permKey === "write" && seen[0].toolName === "write", "gate-allow: gate consulted once with permKey=write");
    check(seen[0] && seen[0].args && seen[0].args.path === "f-allow.txt", "gate-allow: gate received the call args");
  }

  /* ── 3. gate deny → write denied ── */
  {
    workflowEngine.configure({ permissionGate: async () => false });
    const p = makeScriptedProvider([
      toolCall("write", { path: "f-deny2.txt", content: "nope" }),
      "done",
    ]);
    workflowEngine.configure({ makeProvider: () => p });
    await runScenario("gate-deny");
    check(!fs.existsSync(path.join(TMP, "f-deny2.txt")), "gate-deny: write NOT executed");
    check(lastMessageSays(p, "permission denied"), "gate-deny: denial reached the subagent");
  }

  /* ── 4. classifier escalation rides the gate WITH its reason ──
   * taskkill is a bashguard ASK-class command (force-kills processes);
   * `taskkill /F /PID 999999` targets a nonexistent PID — harmless when the
   * approval lets it through, and the output proves real execution. */
  const ASK_CMD = "taskkill /F /PID 999999";
  {
    const seen = [];
    workflowEngine.configure({
      permissionGate: async (req) => { seen.push(req); return true; },
    });
    const p = makeScriptedProvider([toolCall("bash", { command: ASK_CMD }), "done"]);
    workflowEngine.configure({ makeProvider: () => p });
    await runScenario("gate-escalation-allow");
    check(seen.length >= 2, "escalation-allow: gate consulted for the bash call AND the classifier escalation");
    check(seen.some((r) => r.reason && /force-kills/i.test(r.reason)), "escalation-allow: escalation carried the classifier reason");
    check(lastMessageSays(p, "exit code") || lastMessageSays(p, "not found"), "escalation-allow: approved command actually RAN (real output back)");
    check(!lastMessageSays(p, "BLOCKED by safety policy"), "escalation-allow: approved command was not blocked");
  }

  /* ── 5. classifier escalation + gate refusal → bashguard BLOCK stands ── */
  {
    workflowEngine.configure({ permissionGate: async (req) => !req.reason });
    const p = makeScriptedProvider([toolCall("bash", { command: ASK_CMD }), "done"]);
    workflowEngine.configure({ makeProvider: () => p });
    await runScenario("gate-escalation-deny");
    check(lastMessageSays(p, "BLOCKED by safety policy"), "escalation-deny: refused escalation keeps the bashguard BLOCK verdict");
  }

  /* ── 6. deny-all gate does NOT gate read-only tools ── */
  {
    workflowEngine.configure({ permissionGate: async () => false });
    const p = makeScriptedProvider([toolCall("list", {}), "done"]);
    workflowEngine.configure({ makeProvider: () => p });
    await runScenario("gate-readonly");
    check(!lastMessageSays(p, "permission denied"), "readonly: list is never permission-gated");
    check(lastMessageSays(p, "done") || p.state.i >= 2, "readonly: list returned a real result (subagent advanced)");
  }

  console.log(fails === 0 ? "\nworkflow-gate: ALL PASS" : `\nworkflow-gate: ${fails} FAILING`);
  process.exitCode = fails === 0 ? 0 : 1;
})().catch((e) => {
  console.log("FAIL  workflow-gate crashed: " + (e && e.message));
  process.exitCode = 1;
});
