/* UNIFIED WIRE CONTRACT: ALL models default to OpenAI-standard NATIVE tool_calls
 * (`nativeTools !== false`). Explicit `nativeTools: false` selects the legacy
 * `<mtool>` text protocol (with zero spurious warnings). */
const { Agent } = require("../dist/agent/agent.js");
const { sanitizeTrailingAssistants, CONTINUATION_SEPARATOR } = require("../dist/providers/openai.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkUi = () => ({ assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} });
const base = { baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 2, contextCharLimit: 200_000 };

(async () => {
  // (a) the unified resolution matrix (native by default for ALL models; false → legacy text)
  {
    const g1 = new Agent({ ...base, model: "koboldcpp/gpt-oss-20b-F16" }, mkUi());
    assert(g1.nativeTools === true, "wire: harmony + default → NATIVE");
    const g2 = new Agent({ ...base, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, mkUi());
    assert(g2.nativeTools === false, "wire: harmony + nativeTools:false → legacy text");
    const g3 = new Agent({ ...base, model: "google/gemma-2-9b-it" }, mkUi());
    assert(g3.nativeTools === true, "wire: gemma-2 + default → NATIVE (unified)");
    const g3t = new Agent({ ...base, model: "google/gemma-2-9b-it", nativeTools: false }, mkUi());
    assert(g3t.nativeTools === false, "wire: gemma-2 + nativeTools:false → legacy text");
    const ui4 = mkUi();
    const g4 = new Agent({ ...base, model: "Qwen3.6-35B-A3B-Q4_K_M.gguf" }, ui4);
    assert(g4.nativeTools === true, "wire: qwen + default → NATIVE (unified)");
    assert(!g4.history[0].content.includes("[PLAN] state:"), "wire: qwen native does NOT inject Harmony scratchpad");
    assert(ui4.warns.length === 0, "wire: qwen native emits zero obsolete warnings");
    const g5 = new Agent({ ...base, model: "GLM-4.7-Flash-UD-Q4_K_XL.gguf" }, mkUi());
    assert(g5.nativeTools === true, "wire: GLM-4.7 + default → NATIVE (unified)");
    assert(g5.history[0].content.includes("native tool_calls"), "wire: GLM-4.7 uses universal nativeSystemPrompt");
  }

  // (c) runtime model/protocol switch (setConfig) re-resolves cleanly & updates system prompt
  {
    const ui = mkUi();
    const g = new Agent({ ...base, model: "koboldcpp/gpt-oss-20b-F16" }, ui);
    g.setConfig({ ...base, model: "qwen2.5-coder:7b", nativeTools: true });
    assert(g.nativeTools === true, "wire: setConfig to qwen + nativeTools:true → NATIVE");
    assert(ui.warns.length === 0, "wire: setConfig to qwen native emits zero warnings");
    g.setConfig({ ...base, model: "qwen2.5-coder:7b", nativeTools: false });
    assert(g.nativeTools === false && g.history[0].content.includes("<mtool>"), "wire: setConfig to nativeTools:false switches cleanly to <mtool> text prompt");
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
