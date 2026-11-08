/* ROADMAP 0.4 — script-aware token budgeting. DoD: any history over the
 * budget comes back UNDER it (no more 400 context-exceed on fat sessions). */
const { estimateTokens, estimateMessagesTokens } = require("../dist/tokens.js");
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

(async () => {
  // (a) estimator sanity — the live-measured anchors
  const eng = estimateTokens("const x = 42; // the answer to everything\n".repeat(40));
  const charsEng = 53 * 40;
  assert(eng > charsEng / 6 && eng < charsEng / 3, `est: English code ≈4 chars/token (${charsEng} chars → ${eng} tokens)`);
  const ar = estimateTokens("مرحبا بك في المشروع الذي بنيناه معا يوم بعد يوم".repeat(10));
  const charsAr = 46 * 10;
  assert(ar > charsAr / 3 && ar < charsAr / 1.3, `est: Arabic denser than English (${charsAr} chars → ${ar} tokens)`);
  assert(estimateTokens("") === 0, "est: empty → 0");

  // (b) REAL cross-check against llama.cpp usage (live 0.3: 2940 tokens for a
  // ~13KB turn prompt) — the estimator must land in the same ballpark
  const fatPrompt = ("You are CanAgent. " + "complete the task; run pytest; verify. ".repeat(280));
  const est = estimateTokens(fatPrompt);
  assert(est > 1000 && est < 3000, `est: 13KB-ish code-y prompt → ${est} tokens (char/1.8 would say ~${Math.ceil(fatPrompt.length / 1.8)})`);

  // (c) budget gate: history 3× over budget → output UNDER budget
  const agent = new Agent({ ...cfg }, ui);
  (agent).serverCtxTokens = 16384; // simulates /props
  const budget = agent.tokenBudget();
  // 1.25 safety prior (RCA 2026-11-04) + gen-cap-aware reserve (audit P2-2):
// the reserve now covers the REAL generation cap (8192 here), so on a 16k
// ctx the prompt budget is honestly smaller — prompt+generation must fit.
assert(budget > 5000 && budget < 16000, `budget: 16k ctx − gen reserve = ${budget} tokens`);
  const big = "x = ".repeat(40000); // ≈ 10k tokens of junk
  const history = [
    { role: "system", content: "system prompt" },
    { role: "user", content: "TASK: build the thing" },
    { role: "assistant", content: "" },
    { role: "tool", content: "<mresult tool=\"write\">\n" + big + "\n</mresult>" },
    { role: "assistant", content: "step done" },
    { role: "user", content: "[continuation nudge] continue" },
  ];
  const out = await agent.fitToBudget(history, budget);
  const outTokens = estimateMessagesTokens(out);
  assert(outTokens <= budget, `budget: fat history (${estimateMessagesTokens(history)} tok) → result ${outTokens} ≤ ${budget} tok`);
  assert(out.some((m) => m.content === "TASK: build the thing"), "budget: the ORIGINAL TASK is pinned through compaction");

  // (d) small history passes untouched
  const small = [
    { role: "system", content: "sys" },
    { role: "user", content: "tiny task" },
  ];
  const out2 = await agent.fitToBudget(small, budget);
  assert(out2.length === small.length && out2[1].content === "tiny task", "budget: small history passes verbatim");

  console.log(fail === 0 ? `\nTOKEN TESTS: ${pass} PASS / 0 FAIL` : `\nTOKEN TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
