/* F8 regression (production hardening 2026-11-12): workflow run-record
 * INTEGRITY + the run WALL-CLOCK deadline.
 *
 * Integrity: run records are replayed on resume/amend/fill/answer — a
 * tampered record could inject RECORDED world/files/git outcomes into a
 * replayed run. Every persist() now signs the record (HMAC, install key)
 * and every replay path gates: tampered → REFUSED; unsigned legacy →
 * journal discarded, the run re-executes fresh (no replay of poisoned
 * outcomes, but the user is not locked out of their old runs).
 *
 * Deadline: the vm timeout covers only the sync prelude and the watchdog
 * only channel deadlocks — a never-settling async stage burned model spend
 * forever. workflowRunTimeoutMs now stops the run through the same path as
 * a user stop. */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-wf-integrity-"));
process.env.CANAGENT_INSTALL_KEY = path.join(TMP, "install.key"); // isolated key

const { workflowEngine } = require("../dist/workflow/engine.js");
const { compileWorkflow } = require("../dist/workflow/compile.js");
const { FACADE_DTS } = require("../dist/workflow/facade.js");

const runsDir = path.join(TMP, "wf-state", "runs");
let providerCalls = 0;

workflowEngine.configure({
  tools: [],
  getCfg: () => ({ model: "f", baseURL: "http://127.0.0.1:1", apiKey: "k", workflowRunTimeoutMs: 1500, permissions: {}, plugins: { enabled: false } }),
  getCwd: () => TMP,
  emit: () => {},
  stateDir: path.join(TMP, "wf-state"),
  makeProvider: () => ({
    chatAuto: async () => {
      providerCalls++;
      return { content: "done", finishReason: "stop", reasoning: "" };
    },
    chatTools: async () => {
      providerCalls++;
      return { content: "done", finishReason: "stop", reasoning: "", toolCalls: [] };
    },
  }),
});

async function settle(id, timeoutMs = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const s = workflowEngine.snapshot(id);
    if (s && ["completed", "errored", "stopped", "waiting-hole", "waiting-question"].includes(s.status)) return s;
    if (Date.now() - t0 > timeoutMs) throw new Error("run did not settle: " + id);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const finishScript = 'phase("t");\nconst a = agent("w");\nreturn { v: await a.ask("x") };';

(async () => {
  let fails = 0;
  const check = (c, n) => { if (!c) fails++; assert(c, n); };

  /* ── 1. every persisted record carries a signature ── */
  {
    const c = compileWorkflow(finishScript, { facadeDts: FACADE_DTS });
    check(!!c.js, "setup: script compiles");
    const created = await workflowEngine.create({ name: "integrity-ok", script: finishScript });
    await settle(created.runId);
    const raw = JSON.parse(fs.readFileSync(path.join(runsDir, created.runId + ".json"), "utf8"));
    check(typeof raw._sig === "string" && /^[0-9a-f]{64}$/.test(raw._sig), "integrity: persisted record is signed (64-hex _sig)");
  }

  /* ── 2. TAMPERED record → replay refused ── */
  {
    const created = await workflowEngine.create({ name: "integrity-tamper", script: finishScript });
    await settle(created.runId);
    const file = path.join(runsDir, created.runId + ".json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    raw.result = { v: "POISONED-OUTCOME" }; // forged journal outcome
    fs.writeFileSync(file, JSON.stringify(raw), "utf8");
    workflowEngine.loadPersisted(); // re-read from disk (like a fresh boot)
    const r = await workflowEngine.resume(created.runId);
    check(r.ok === false && /integrity check \(signature mismatch\)/.test(String(r.error)), "tamper: replay REFUSED with a signature-mismatch error");
    check(workflowEngine.snapshot(created.runId).status !== "running", "tamper: the poisoned record never re-executed");
  }

  /* ── 3. UNSIGNED legacy record → replays NOTHING, still usable ── */
  {
    const before = providerCalls;
    const created = await workflowEngine.create({ name: "integrity-legacy", script: finishScript });
    await settle(created.runId);
    const afterFirst = providerCalls;
    const file = path.join(runsDir, created.runId + ".json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    delete raw._sig; // a pre-F8 record
    fs.writeFileSync(file, JSON.stringify(raw), "utf8");
    workflowEngine.loadPersisted();
    const r = await workflowEngine.resume(created.runId);
    check(r.ok === true, "legacy: unsigned record still resumes (the user is not locked out)");
    await settle(created.runId);
    check(providerCalls > afterFirst && providerCalls >= before + 2, "legacy: the journal was NOT replayed — the ask re-executed fresh");
  }

  /* ── 4. WALL-CLOCK deadline stops a never-settling run ── */
  {
    const SCRIPT = 'phase("hang");\nconst a = agent("w");\nawait a.ask("x");\nawait new Promise(() => {});';
    const c = compileWorkflow(SCRIPT, { facadeDts: FACADE_DTS });
    check(!!c.js, "deadline: hanging script compiles");
    const created = await workflowEngine.create({ name: "deadline", script: SCRIPT });
    const s = await settle(created.runId, 30_000);
    check(s.status === "stopped", `deadline: the never-settling run was STOPPED (got ${s.status})`);
    check((s.logs || []).some((l) => String(l).includes("[deadline]")), "deadline: the reason is in the run log");
    const elapsed = Date.now() - Date.now(); // settle() already bounded it
    void elapsed;
  }

  console.log(fails === 0 ? "\nworkflow-integrity: ALL PASS" : `\nworkflow-integrity: ${fails} FAILING`);
  process.exitCode = fails === 0 ? 0 : 1;
})().catch((e) => {
  console.log("FAIL  workflow-integrity crashed: " + (e && e.message));
  process.exitCode = 1;
});
