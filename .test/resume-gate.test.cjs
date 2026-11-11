/* F2 regression (production hardening 2026-11-11): resume_workflow_run rides
 * the workflow permission gate. It was the ONLY state-changing lifecycle tool
 * without needsPermission — a run parked by an earlier session could be
 * re-executed (journal replay) with zero user consent, even under
 * permissions.workflow = "ask".
 *
 * Proven here against dist/ (behavioral.test.cjs harness pattern, one process
 * per file so the engine singleton is fresh):
 *   1. permissions.workflow = "deny" → the call is refused BEFORE the engine
 *      is ever consulted (bare run id → still permission-first).
 *   2. permissions.workflow = "ask"  → the SAME approval UI fires with kind
 *      "workflow" AND the enriched card (run name + script head) — approval
 *      then really resumes: the stopped run re-executes to its hole.
 *   3. the tool spec declares needsPermission (schema-level honesty). */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { workflowEngine } = require("../dist/workflow/engine.js");
const { compileWorkflow } = require("../dist/workflow/compile.js");
const { FACADE_DTS } = require("../dist/workflow/facade.js");
const { TOOLS } = require("../dist/tools/index.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-resume-gate-"));
const engineCfg = {
  model: "fake-model", baseURL: "http://127.0.0.1:1", apiKey: "k",
  maxIterations: 10, requestTimeoutMs: 30000, maxTokens: null,
  contextCharLimit: 100000,
  permissions: { bash: "allow", write: "allow", edit: "allow", browser: "allow", computer: "allow", workflow: "allow" },
  plugins: { enabled: false },
};

// subagents inside the resumed run answer from ONE scripted reply ("done")
workflowEngine.configure({
  tools: TOOLS,
  getCfg: () => engineCfg,
  getCwd: () => TMP,
  emit: () => {},
  stateDir: path.join(TMP, "wf-state"),
  makeProvider: () => ({
    chatAuto: async () => ({ content: "done", finishReason: "stop", reasoning: "" }),
    chatTools: async () => ({ content: "done", finishReason: "stop", reasoning: "", toolCalls: [] }),
  }),
});

const SCRIPT = [
  'phase("demo");',
  'const a = agent("w");',
  'await a.ask("warm up");',
  'return await hole<string>("gate", "waiting for a decision");',
].join("\n");

async function waitFor(pred, what, timeoutMs = 30_000) {
  const t0 = Date.now();
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error("timeout: " + what);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** A run parked at a hole, then stopped — the exact "resume me" state. */
async function makeStoppedRun() {
  const c = compileWorkflow(SCRIPT, { facadeDts: FACADE_DTS });
  if (!c.js) throw new Error("script did not compile: " + JSON.stringify(c.diagnostics));
  const created = await workflowEngine.create({ name: "resume-gate-demo", script: SCRIPT });
  if (!created.ok) throw new Error("create failed");
  await waitFor(() => workflowEngine.snapshot(created.runId)?.status === "waiting-hole", "run parks at hole");
  await workflowEngine.stop(created.runId);
  return created.runId;
}

const baseCfg = loadConfig();
baseCfg.nativeTools = false;
baseCfg.model = "qwen2.5-coder:7b";
baseCfg.plugins = { enabled: false };

function makeUi(capture) {
  return {
    warns: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
    warn(m) { this.warns.push(m); },
    approveTool: async (kind, call) => { capture.push({ kind, call }); return true; },
    renderMarkdown() {},
  };
}

function scriptedAgent(cfg, ui, script) {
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

const resumeCall = (runId) => '<mtool>\n{"name":"resume_workflow_run","args":{"run_id":"' + runId + '"}}\n</mtool>';
const mresults = (agent) => agent.visibleMessages().filter((m) => m.role === "user" && m.content.includes("<mresult")).map((m) => m.content).join("\n");

(async () => {
  let fails = 0;
  const check = (c, n) => { if (!c) fails++; assert(c, n); };

  /* ── 1. deny → refused BEFORE the engine, no approval ever shown ── */
  {
    const capture = [];
    const cfg = { ...baseCfg, permissions: { ...baseCfg.permissions, workflow: "deny" } };
    const a = scriptedAgent(cfg, makeUi(capture), [resumeCall("dwf-nope"), "understood."]);
    await a.run("F2 deny");
    check(mresults(a).includes("ERROR: permission denied"), "deny: resume refused by the permission gate");
    check(capture.length === 0, "deny: no approval dialog was even offered");
    check(!workflowEngine.listRuns().some((r) => r.id === "dwf-nope"), "deny: engine was never consulted (no such run needed)");
  }

  /* ── 2. ask + user approval → enriched card, REAL resumption ── */
  {
    const runId = await makeStoppedRun();
    const capture = [];
    const cfg = { ...baseCfg, permissions: { ...baseCfg.permissions, workflow: "ask" } };
    const a = scriptedAgent(cfg, makeUi(capture), [resumeCall(runId), "resumed."]);
    await a.run("F2 ask-approve");
    check(capture.length === 1 && capture[0].kind === "workflow" && capture[0].call.name === "resume_workflow_run", "ask: approval fired once as a workflow permission");
    const card = JSON.stringify(capture[0].call.args || {});
    check(card.includes("resume-gate-demo"), "ask: approval card shows WHAT is resumed (run name enriched)");
    check(card.includes("phase"), "ask: approval card shows the script head (enriched)");
    check(mresults(a).includes("RUN RESUMED"), "ask: approval really resumed the run (tool succeeded)");
    await waitFor(() => workflowEngine.snapshot(runId)?.status === "waiting-hole", "resumed run re-executes to its hole");
    check(workflowEngine.snapshot(runId)?.status === "waiting-hole", "ask: the stopped run actually re-executed (parked at its hole again)");
  }

  /* ── 3. the tool spec declares the permission (schema honesty) ── */
  {
    const spec = TOOLS.find((t) => t.spec.name === "resume_workflow_run")?.spec;
    check(spec && spec.needsPermission === "workflow", "spec: resume_workflow_run declares needsPermission=workflow");
  }

  console.log(fails === 0 ? "\nresume-gate: ALL PASS" : `\nresume-gate: ${fails} FAILING`);
  process.exitCode = fails === 0 ? 0 : 1;
})().catch((e) => {
  console.log("FAIL  resume-gate crashed: " + (e && e.message));
  process.exitCode = 1;
});
