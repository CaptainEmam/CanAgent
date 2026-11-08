/* ROADMAP 1.8 — FINAL WIRE CONTRACT: native ⟺ harmony. Non-harmony models
 * always run the text protocol; nativeTools:true on them is ignored+warned. */
const { Agent } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkUi = () => ({ assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} });
const base = { baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 2, contextCharLimit: 200_000 };

(async () => {
  // (a) the resolution matrix
  {
    const g1 = new Agent({ ...base, model: "koboldcpp/gpt-oss-20b-F16" }, mkUi()); // harmony, default
    assert(g1.nativeTools === true, "wire: harmony + default → NATIVE");
    const g2 = new Agent({ ...base, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, mkUi()); // harmony, legacy opt-in
    assert(g2.nativeTools === false, "wire: harmony + nativeTools:false → legacy text (test surface)");
    const g3 = new Agent({ ...base, model: "google/gemma-2-9b-it" }, mkUi()); // non-harmony, default
    assert(g3.nativeTools === false, "wire: gemma + default → TEXT");
    const ui4 = mkUi();
    const g4 = new Agent({ ...base, model: "qwen2.5-coder:7b", nativeTools: true }, ui4); // non-harmony, forced
    assert(g4.nativeTools === false, "wire: qwen + nativeTools:true → IGNORED (text)");
    assert(ui4.warns.some((w) => w.includes("harmony/gemma-family (gpt-oss / gemma) only")), "wire: the ignore is WARNED to the user");
  }

  // (c) runtime model switch (setConfig) re-resolves + warns
  {
    const ui = mkUi();
    const g = new Agent({ ...base, model: "koboldcpp/gpt-oss-20b-F16" }, ui);
    g.setConfig({ ...base, model: "qwen2.5-coder:7b", nativeTools: true });
    assert(g.nativeTools === false, "wire: setConfig to non-harmony+forced → text");
    assert(ui.warns.some((w) => w.includes("harmony/gemma-family (gpt-oss / gemma) only")), "wire: setConfig warns on the unsupported combo");
  }

  console.log(fail === 0 ? `\nWIRE CONTRACT TESTS: ${pass} PASS / 0 FAIL` : `\nWIRE CONTRACT TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });
