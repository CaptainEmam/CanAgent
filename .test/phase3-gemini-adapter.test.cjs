/* Phase 3 Native Google Gemini Adapter Suite (2026-11-30):
 * Pins:
 *  1) Zero-migration factory dispatch: both /v1beta/openai and /v1beta on
 *     generativelanguage.googleapis.com -> GeminiProvider; OpenRouter & local
 *     servers stay on OpenAIProvider.
 *  2) Native body: systemInstruction, sanitizeGeminiSchema (strips $schema /
 *     additionalProperties / fills empty items:{}), vision inlineData, exact
 *     functionResponse.name resolution, adjacent tool merge, thoughtSignature replay.
 *  3) Native thinkingConfig: Gemini 2.5 thinkingBudget (incl. true 0 OFF),
 *     Gemini 3 thinkingLevel (HIGH/MEDIUM/LOW/MINIMAL), Gemini 2.0 omitted.
 *  4) Native SSE streaming: x-goog-api-key header (never ?key= in URL), thought
 *     parts, functionCall + thoughtSignature capture, usageMetadata cache &
 *     thoughts token telemetry feeding SpendGuard discount.
 *  5) Full Agent 2-round loop on GeminiProvider replaying thoughtSignature.
 *  6) Filtered /v1beta/models (excludes embeddings/imagen/veo), 400 thinkingConfig
 *     self-heal, and pre-flight BudgetExceededError. */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createProvider, isGeminiNativeEndpoint } = require("../dist/providers/factory.js");
const { GeminiProvider, sanitizeGeminiSchema } = require("../dist/providers/gemini.js");
const { OpenAIProvider, getUsage, resetUsage } = require("../dist/providers/openai.js");
const { BudgetExceededError, estimateSessionUsd } = require("../dist/providers/spend-guard.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const mkCfg = (overrides) => ({
  model: "gemini-3-pro",
  baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
  apiKey: "AIza-test-key",
  maxIterations: 6,
  requestTimeoutMs: 10_000,
  retryBaseMs: 20,
  maxTokens: null,
  contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" },
  autoSession: false,
  workspace: "",
  ...overrides,
});

(async () => {
  // ── 1) Zero-migration factory dispatch
  {
    assert(isGeminiNativeEndpoint("https://generativelanguage.googleapis.com/v1beta/openai"), "p3-1a: existing /v1beta/openai URL dispatches to native GeminiProvider");
    assert(isGeminiNativeEndpoint("https://generativelanguage.googleapis.com/v1beta"), "p3-1a: native /v1beta URL dispatches to GeminiProvider");
    assert(createProvider(mkCfg({})) instanceof GeminiProvider, "p3-1b: createProvider returns GeminiProvider");
    assert(createProvider(mkCfg({ baseURL: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-pro" })) instanceof OpenAIProvider, "p3-1b: OpenRouter Gemini stays on OpenAIProvider");
    assert(createProvider(mkCfg({ baseURL: "http://localhost:8080/v1", model: "gemma-4-26b" })) instanceof OpenAIProvider, "p3-1b: local Gemma stays on OpenAIProvider");
  }

  // ── 2) Schema sanitization + native body translation + thoughtSignature replay
  {
    const clean = sanitizeGeminiSchema({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      additionalProperties: false,
      properties: {
        rows: { type: "array", items: { type: "array", items: {} } },
      },
    });
    assert(!clean.$schema && !("additionalProperties" in clean), "p3-2a: sanitizeGeminiSchema strips $schema and additionalProperties");
    assert(clean.properties.rows.items.items.type === "string", "p3-2a: empty items:{} filled with {type:'string'}");

    const gem = new GeminiProvider(mkCfg({ model: "gemini-3-pro", reasoning: { level: "high" } }));
    const tools = [
      { type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", additionalProperties: false, properties: { path: { type: "string" } }, required: ["path"] } } },
    ];
    const body = JSON.parse(
      gem.body(
        [
          { role: "system", content: "System rules." },
          { role: "user", content: "Inspect image and files", images: ["data:image/jpeg;base64,/9j/4AAQ"] },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "gfc_0", name: "read", args: { path: "a.py" }, extraContent: { google: { thought_signature: "sig-g3-001" } } },
              { id: "gfc_1", name: "read", args: { path: "b.py" } },
            ],
          },
          { role: "tool", tool_call_id: "gfc_0", content: "a = 1" },
          { role: "tool", tool_call_id: "gfc_1", content: "b = 2" },
        ],
        tools,
      ),
    );
    assert(body.systemInstruction?.parts?.[0]?.text === "System rules.", "p3-2b: systemInstruction extracted cleanly");
    assert(body.tools?.[0]?.functionDeclarations?.[0]?.name === "read" && !("additionalProperties" in body.tools[0].functionDeclarations[0].parameters), "p3-2b: tools translated and sanitized");
    assert(body.contents.length === 3, `p3-2c: two tool responses merged into one user turn (got ${body.contents.length})`);
    assert(body.contents[0].parts.some((p) => p.inlineData?.mimeType === "image/jpeg"), "p3-2c: vision image converted to inlineData");
    assert(body.contents[1].role === "model" && body.contents[1].parts[0].thoughtSignature === "sig-g3-001", "p3-2d: Gemini 3 thoughtSignature replayed on functionCall part");
    assert(body.contents[2].parts.length === 2 && body.contents[2].parts[0].functionResponse?.name === "read" && body.contents[2].parts[1].functionResponse?.name === "read", "p3-2e: functionResponse resolves exact function name from tool_call_id");
    assert(body.generationConfig?.thinkingConfig?.thinkingLevel === "HIGH" && body.generationConfig.thinkingConfig.includeThoughts === true, "p3-2f: Gemini 3 high -> thinkingLevel=HIGH + includeThoughts");
  }

  // ── 3) thinkingConfig matrix: Gemini 2.5 vs 3 vs 2.0 + suppressThinkingForNextRequest
  {
    const g25 = new GeminiProvider(mkCfg({ model: "gemini-2.5-flash", reasoning: { level: "medium" } }));
    const b25m = JSON.parse(g25.body([{ role: "user", content: "hi" }]));
    assert(b25m.generationConfig?.thinkingConfig?.thinkingBudget === 8192, "p3-3a: Gemini 2.5 medium -> thinkingBudget=8192");

    g25.suppressThinkingForNextRequest();
    const b25off = JSON.parse(g25.body([{ role: "user", content: "hi" }]));
    assert(b25off.generationConfig?.thinkingConfig?.thinkingBudget === 0, "p3-3b: Gemini 2.5 suppressThinking -> thinkingBudget=0 (true OFF)");

    const g3off = new GeminiProvider(mkCfg({ model: "gemini-3-flash", reasoning: { level: "off" } }));
    const b3off = JSON.parse(g3off.body([{ role: "user", content: "hi" }]));
    assert(b3off.generationConfig?.thinkingConfig?.thinkingLevel === "MINIMAL", "p3-3c: Gemini 3 off -> thinkingLevel=MINIMAL");

    const g20 = new GeminiProvider(mkCfg({ model: "gemini-2.0-flash", reasoning: { level: "high" } }));
    const b20 = JSON.parse(g20.body([{ role: "user", content: "hi" }]));
    assert(b20.generationConfig?.thinkingConfig === undefined, "p3-3d: Gemini 2.0 omits thinkingConfig");
  }

  // ── 4) Native SSE streaming + x-goog-api-key + usageMetadata cache accounting
  {
    resetUsage();
    const gem = new GeminiProvider(mkCfg({ model: "models/gemini-3-pro" }));
    const sseChunks = [
      'data: {"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"Analyzing main.py"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Checking file."}]}}]}\n\n',
      'data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"read","args":{"path":"main.py"}},"thoughtSignature":"sig-stream-999"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":40000,"cachedContentTokenCount":35000,"candidatesTokenCount":60,"thoughtsTokenCount":140}}\n\n',
    ];
    const origFetch = global.fetch;
    let seenUrl = "";
    let seenHeaders = null;
    global.fetch = async (url, init) => {
      seenUrl = String(url);
      seenHeaders = init?.headers || {};
      const stream = new ReadableStream({
        start(ctrl) {
          const enc = new TextEncoder();
          for (const c of sseChunks) ctrl.enqueue(enc.encode(c));
          ctrl.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    try {
      let deltas = "";
      let thinkDeltas = "";
      const ch = await gem.chatToolsStream(
        [{ role: "user", content: "read main.py" }],
        [{ type: "function", function: { name: "read", parameters: { type: "object" } } }],
        (d) => (deltas += d),
        (t) => (thinkDeltas += t),
      );
      assert(seenUrl === "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro:streamGenerateContent?alt=sse", `p3-4a: normalized native SSE URL without models/ or ?key= (${seenUrl})`);
      assert(seenHeaders["x-goog-api-key"] === "AIza-test-key" && !seenUrl.includes("AIza"), "p3-4a: API key sent safely in x-goog-api-key header (never in URL)");
      assert(deltas === "Checking file." && thinkDeltas === "Analyzing main.py", "p3-4b: streamed thought & text deltas cleanly");
      assert(ch.finishReason === "tool_calls" && ch.toolCalls?.[0]?.name === "read" && ch.toolCalls[0].extraContent?.google?.thought_signature === "sig-stream-999", "p3-4c: captured native functionCall & thoughtSignature");
      const u = getUsage();
      assert(u.tokensIn === 40000 && u.cachedTokensIn === 35000 && u.tokensOut === 200, `p3-4d: usageMetadata tracked (in=${u.tokensIn}, cached=${u.cachedTokensIn}, out=${u.tokensOut})`);
      const cachedUsd = estimateSessionUsd(u, "gemini-3-pro", "https://generativelanguage.googleapis.com/v1beta");
      const uncachedUsd = estimateSessionUsd({ ...u, cachedTokensIn: 0 }, "gemini-3-pro", "https://generativelanguage.googleapis.com/v1beta");
      assert(cachedUsd < uncachedUsd * 0.3, `p3-4e: SpendGuard reflects >70% Gemini cache savings ($${cachedUsd} vs $${uncachedUsd})`);
    } finally {
      global.fetch = origFetch;
      resetUsage();
    }
  }

  // ── 5) Full Agent 2-round loop on GeminiProvider replaying thoughtSignature
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-gem-"));
    setWorkspace(tmp);
    fs.writeFileSync(path.join(tmp, "note.txt"), "hello gemini native\n", "utf8");
    const sentBodies = [];
    const origFetch = global.fetch;
    let round = 0;
    global.fetch = async (_url, init) => {
      round++;
      sentBodies.push(JSON.parse(String(init.body)));
      if (round === 1) {
        const sse =
          'data: {"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"Read note.txt"},{"functionCall":{"name":"read","args":{"path":"note.txt"}},"thoughtSignature":"sig_loop_r1"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":120,"candidatesTokenCount":20}}\n\n';
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      const sse2 =
        'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"note.txt says: hello gemini native"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":150,"cachedContentTokenCount":120,"candidatesTokenCount":12}}\n\n';
      return new Response(sse2, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    const ui = {
      assistantStreamStart() { return { onDelta() {}, end() {} }; },
      toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
      warn() {}, approveTool: async () => true, renderMarkdown() {},
    };
    try {
      const ag = new Agent(mkCfg({ plugins: { enabled: false }, subagents: { mode: "explorer" } }), ui);
      await ag.run("read note.txt");
      assert(sentBodies.length === 2, `p3-5a: Agent completed 2-round native Gemini loop (rounds=${sentBodies.length})`);
      const r2 = sentBodies[1].contents;
      const modelTurn = r2.find((c) => c.role === "model");
      assert(modelTurn?.parts?.[0]?.thoughtSignature === "sig_loop_r1", "p3-5b: Agent round 2 replayed exact thoughtSignature to Gemini");
      const toolResp = r2[r2.length - 1].parts[0].functionResponse;
      assert(toolResp?.name === "read" && String(toolResp.response?.output || "").includes("hello gemini native"), "p3-5c: Agent round 2 sent native functionResponse with resolved tool name");
    } finally {
      global.fetch = origFetch;
      fs.rmSync(tmp, { recursive: true, force: true });
      resetUsage();
    }
  }

  // ── 6) Filtered /v1beta/models, 400 thinkingConfig self-heal, BudgetExceededError
  {
    const origFetch = global.fetch;
    let calls = 0;
    const bodies = [];
    global.fetch = async (url, init) => {
      if (String(url).includes("/models?")) {
        return new Response(
          JSON.stringify({
            models: [
              { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
              { name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"] },
              { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
              { name: "models/imagen-3.0-generate-002", supportedGenerationMethods: ["generateContent"] },
            ],
          }),
          { status: 200 },
        );
      }
      calls++;
      bodies.push(JSON.parse(String(init.body)));
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "Budget 0 is invalid. This model only works in thinking mode." } }), { status: 400 });
      }
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "healed-gem" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200 });
    };
    resetUsage();
    try {
      const gem = new GeminiProvider(mkCfg({ model: "gemini-2.5-pro", reasoning: { level: "off" } }));
      const models = await gem.listModels();
      assert(models.length === 2 && models[0] === "gemini-2.5-pro" && models[1] === "gemini-3-flash", `p3-6a: /v1beta/models filters out embeddings/imagen & strips models/ (${JSON.stringify(models)})`);
      const r = await gem.chat([{ role: "user", content: "hi" }]);
      assert(r.content === "healed-gem" && calls === 2 && bodies[1].generationConfig?.thinkingConfig === undefined, "p3-6b: 400 Budget 0 invalid self-healed cleanly");

      const overGem = new GeminiProvider(mkCfg({ budget: { maxSessionTokens: 5 } }));
      let fetchCount = 0;
      global.fetch = async () => { fetchCount++; return new Response("{}", { status: 200 }); };
      let caught = null;
      try { await overGem.chat([{ role: "user", content: "hi" }]); } catch (e) { caught = e; }
      assert(caught instanceof BudgetExceededError && fetchCount === 0, "p3-6c: GeminiProvider enforces SpendGuard BEFORE fetch()");
    } finally {
      global.fetch = origFetch;
      resetUsage();
    }
  }

  console.log(`\nPHASE 3 GEMINI ADAPTER SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
