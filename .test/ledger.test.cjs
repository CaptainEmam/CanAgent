/* ROADMAP 0.5 — the request path NEVER calls the LLM for the state ledger.
 * Deterministic serve this round → background build at teardown → cache. */
const { Agent } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ui = {
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {},
};
const cfg = {
  model: "koboldcpp/gpt-oss-20b-F16", baseURL: "http://127.0.0.1:9999", apiKey: "",
  maxIterations: 2, nativeTools: false, contextCharLimit: 200_000,
};
const LEDGER = "OBJECTIVE: build team tracker\nFILES: app/main.py created\nDECISIONS: async SQLAlchemy\nOPEN ISSUES: pytest red\nNEXT STEP: fix auth import";

(async () => {
  const agent = new Agent({ ...cfg }, ui);
  agent.serverCtxTokens = 16384;
  let chatAutoCalls = 0;
  agent.provider = {
    chatAuto: async () => { chatAutoCalls++; return { content: LEDGER, finishReason: "stop" }; },
    chatTools: async () => { throw new Error("must not stream"); },
    chatToolsStream: async () => { throw new Error("must not stream"); },
  };

  const big = "payload line for compaction. ".repeat(214); // ≈6KB tool dump each
  // 30 fat tool results: even AFTER Tier-1 compression (head+tail per msg)
  // they exceed the 12288-token budget → the Tier-2 branch is reached
  const history = [
    { role: "system", content: "system prompt" },
    { role: "user", content: "TASK: build the team tracker app" },
  ];
  for (let k = 0; k < 30; k++) {
    history.push({ role: "assistant", content: `step ${k}` });
    history.push({ role: "tool", content: `<mresult tool="write">\n${big}\n</mresult>` });
  }
  history.push({ role: "user", content: "[continuation nudge] continue" });

  // (a) round 1: over budget → deterministic serve, ZERO LLM calls
  const budget = agent.tokenBudget();
  const out1 = await agent.fitToBudget(history, budget);
  const { estimateMessagesTokens } = require("../dist/tokens.js");
  assert(estimateMessagesTokens(out1) <= budget, `ledger: overflow served deterministically (${estimateMessagesTokens(out1)} ≤ ${budget})`);
  assert(chatAutoCalls === 0, `ledger: fitToBudget made ZERO LLM calls (got ${chatAutoCalls})`);
  assert(agent.ledgerPending !== null, "ledger: build queued for teardown");

  // (b) teardown build: fire-and-forget → await the job, cache populated
  void agent.buildLedgerNow === undefined; // method exists on prototype
  await agent.runTeardown ? await new Promise((r) => setTimeout(r, 50)) : null;
  // call the private builder directly (the teardown path fires it detached)
  await agent.buildLedgerNow();
  assert(chatAutoCalls === 1, `ledger: built exactly ONCE after the turn (got ${chatAutoCalls})`);
  assert(agent.compactSummary !== null && agent.compactSummary.text.includes("OBJECTIVE"), "ledger: cache populated with the state ledger");

  // (c) round 2: the cached ledger rides IN the request
  const out2 = await agent.fitToBudget(history, budget);
  assert(out2.some((m) => m.content.includes("compacted context ledger")), "ledger: cached ledger injected in the request");
  assert(chatAutoCalls === 1, `ledger: still exactly 1 LLM call (cache reused — got ${chatAutoCalls})`);
  assert(estimateMessagesTokens(out2) <= budget, "ledger: ledger-bearing request still under budget");

  // (d) fresh cache → no duplicate build queued for identical input
  const pendBefore = JSON.stringify(agent.ledgerPending);
  await agent.fitToBudget(history, budget);
  const pendAfter = JSON.stringify(agent.ledgerPending);
  assert(pendBefore === pendAfter, "ledger: fresh cache → no redundant rebuild queued");

  console.log(fail === 0 ? `\nLEDGER TESTS: ${pass} PASS / 0 FAIL` : `\nLEDGER TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
