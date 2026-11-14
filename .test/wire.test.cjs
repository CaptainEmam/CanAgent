/* ROADMAP 1.8 — FINAL WIRE CONTRACT: native ⟺ harmony. Non-harmony models
 * always run the text protocol; nativeTools:true on them is ignored+warned. */
const { Agent } = require("../dist/agent/agent.js");
const { sanitizeTrailingAssistants, CONTINUATION_SEPARATOR } = require("../dist/providers/openai.js");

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

  // (d) TRAILING-ASSISTANT SHIELD — Retry/steer mid-generation يترك الذيل
  // assistant+assistant، وKobold يرفض بـ 400. الفاصل يُحقن في نقطة الـ wire
  // الوحيدة (body()) — الدالة نقية ومفحوصة هنا في كل الحالات.
  {
    const A = (c) => ({ role: "assistant", content: c });
    const U = (c) => ({ role: "user", content: c });

    // (d1) run of 2 → فاصل user واحد قبل الأخيرة
    let r = sanitizeTrailingAssistants([U("q"), A("a1"), A("a2")]);
    assert(r.map((m) => m.role).join(",") === "user,assistant,user,assistant", "shield d1) run-of-2 → user separator between them");
    assert(r[2].content === CONTINUATION_SEPARATOR && r[2].content.startsWith("["), "shield d1b) the separator is the harness notice (starts with '[' — never counted as real user text)");
    assert(r[3].content === "a2", "shield d1c) the last assistant message is preserved verbatim");

    // (d2) run of 3 → فاصلان، لا زوج متتالي في الذيل
    r = sanitizeTrailingAssistants([U("q"), A("a1"), A("a2"), A("a3")]);
    const roles = r.map((m) => m.role).join(",");
    assert(roles === "user,assistant,user,assistant,user,assistant", "shield d2) run-of-3 → all adjacent tail pairs broken");
    assert(!/(assistant,assistant)/.test(roles.slice(roles.lastIndexOf("user"))), "shield d2b) no consecutive assistants remain at the end");

    // (d3) assistant واحد في الذيل → untouched حرفياً
    r = sanitizeTrailingAssistants([U("q"), A("a1")]);
    assert(r.length === 2 && r[1].content === "a1", "shield d3) single assistant tail → untouched");

    // (d4) ذيل tool (assistant+toolCalls ثم النتيجة) → untouched (سليم عند Kobold)
    r = sanitizeTrailingAssistants([U("q"), { role: "assistant", content: "", toolCalls: [{ id: "x", name: "bash", args: {} }] }, { role: "tool", content: "res", tool_call_id: "x" }]);
    assert(r.length === 3 && r[2].role === "tool", "shield d4) tool-result tail → untouched");

    // (d5) أزواج assistant وسط القائمة مشروعة — لا تُمس
    r = sanitizeTrailingAssistants([A("a1"), A("a2"), U("q"), A("a3")]);
    assert(r.length === 4 && r[0].role === "assistant" && r[1].role === "assistant", "shield d5) mid-list assistant pairs are legal — untouched");

    // (d6) الحالات القصيرة
    assert(sanitizeTrailingAssistants([]).length === 0 && sanitizeTrailingAssistants([U("q")]).length === 1, "shield d6) empty/single-message lists → untouched");
  }

  console.log(fail === 0 ? `\nWIRE CONTRACT TESTS: ${pass} PASS / 0 FAIL` : `\nWIRE CONTRACT TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });
