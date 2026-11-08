/* ROADMAP 1.7 — Harmony decoder: every live-recorded channel shape resolves
 * to structured segments (reference: openai/harmony, see REFS.md). */
const { decodeHarmonyText } = require("../dist/harmony.js");
const { OpenAIProvider } = require("../dist/providers/openai.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  // (1) canonical full-token FINAL
  {
    const d = decodeHarmonyText("<|channel|>final<|message|>Hello world<|end|>");
    assert(d.hasHarmony && d.finalText === "Hello world" && !d.hasLeak, "harmony: canonical final extracted");
    assert(d.segments[0].channel === "final", "harmony: canonical segment channel = final");
  }

  // (2) canonical analysis-only → reasoning junk, no reply
  {
    const d = decodeHarmonyText("<|channel|>analysis<|message|>We need to plan the approach<|end|>");
    assert(d.hasHarmony && d.finalText === "" && d.hasLeak, "harmony: analysis-only → leak (no reply)");
    assert(d.segments[0].channel === "analysis" && d.segments[0].text.includes("plan the approach"), "harmony: analysis payload preserved in segments");
  }

  // (3) analysis THEN final (multi-segment canonical)
  {
    const d = decodeHarmonyText("<|channel|>analysis<|message|>think first<|end|><|channel|>final<|message|>the answer<|end|>");
    assert(d.finalText === "the answer", "harmony: multi-segment final survives");
    assert(d.segments.length === 2 && d.segments[0].channel === "analysis", "harmony: both segments structured");
  }

  // (4) markerless wet-glue: commentary glued to capital (live shape)
  {
    const d = decodeHarmonyText("commentaryWe need cluster_manager, tests, verify. Also handle partitioning.");
    assert(d.hasHarmony && d.segments[0].channel === "commentary", "harmony: wet-glue commentary boundary");
    assert(d.segments[0].text.includes("cluster_manager"), "harmony: commentary payload kept");
    assert(d.finalText === "" && d.hasLeak, "harmony: commentary-only → leak");
  }

  // (5) the FULL live leak (session 2026-10-28): narration + tool-call dump
  {
    const leak = "commentaryWe need cluster_manager, tests, _verify_chaos. Also need to handle partitioning.\n\nLet's implement node endpoint to disable peer.\n\nLet's code.assistantcommentary to=functions.writecommentary code" +
      '{"path":"chaos_cluster/node.py","patch":"*** Begin Patch\\n*** Update File: chaos_cluster/node.py\\n*** End Patch"}';
    const d = decodeHarmonyText(leak);
    assert(d.hasHarmony && d.hasLeak, "harmony: live leak detected (no final content)");
    assert(d.toolCalls.length >= 1 && d.toolCalls[0].name === "write", "harmony: tool-call candidate recovered (write)");
    assert(d.toolCalls[0].argsRaw.includes("chaos_cluster/node.py"), "harmony: tool args captured");
    // and through stripHarmony: the whole dump drops
    assert(OpenAIProvider.stripHarmony(leak) === "", "harmony: stripHarmony drops the dump entirely");
  }

  // (6) markerless glued FINAL with Arabic (live: "finalتم إنشاء")
  {
    const d = decodeHarmonyText("finalتم إنشاء الملف بنجاح");
    assert(d.hasHarmony && d.finalText === "تم إنشاء الملف بنجاح", "harmony: wet-glued final with Arabic cleaned");
    assert(OpenAIProvider.stripHarmony("finalتم إنشاء الملف بنجاح") === "تم إنشاء الملف بنجاح", "harmony: stripHarmony returns clean Arabic");
  }

  // (7) assistant-glued to Arabic mid-text (live: "…test_auth.pyassistantعذرًا")
  {
    const d = decodeHarmonyText("done with tests/test_auth.pyassistantعذرًا على الإرباك");
    assert(d.hasHarmony, "harmony: assistant-glue boundary detected");
    assert(d.finalText.includes("عذرًا على الإرباك"), "harmony: post-glue Arabic text recovered as final");
    assert(!d.finalText.includes("assistant"), "harmony: the role word is consumed");
  }

  // (8) plain text NEVER flagged ("the final answer" mid-sentence)
  {
    const d = decodeHarmonyText("the final answer is 42, and my assistant helped");
    assert(!d.hasHarmony && d.hasLeak === false, "harmony: plain text untouched (no false boundary)");
    assert(OpenAIProvider.stripHarmony("the final answer is 42, and my assistant helped") === "the final answer is 42, and my assistant helped", "harmony: plain text passes verbatim");
  }

  // (9) tool-call with code{} on commentary (Kobold native-fail form)
  {
    const d = decodeHarmonyText("commentary to=functions.write code{\"path\":\"a.py\",\"content\":\"hi\"}");
    assert(d.toolCalls.length === 1 && d.toolCalls[0].name === "write", "harmony: to=functions.write code{} recovered");
    assert(JSON.parse(d.toolCalls[0].argsRaw).path === "a.py", "harmony: args JSON balanced");
  }

  // (10) empty + non-harmony inputs
  {
    assert(decodeHarmonyText("").finalText === "" && !decodeHarmonyText("").hasHarmony, "harmony: empty safe");
    assert(OpenAIProvider.stripHarmony("just a normal reply") === "just a normal reply", "harmony: normal reply passthrough");
  }

  // (11) regression anchors (loop suite shapes): stray tokens stripped
  {
    assert(OpenAIProvider.stripHarmony("<|end|>clean text<|start|>") === "clean text", "harmony: stray tokens stripped from plain content");
  }

  console.log(fail === 0 ? `\nHARMONY TESTS: ${pass} PASS / 0 FAIL` : `\nHARMONY TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });
