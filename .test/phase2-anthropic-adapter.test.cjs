/* Phase 2 Native Anthropic Messages Adapter Suite (2026-11-30):
 * Pins:
 *  1) Factory dispatch: api.anthropic.com -> AnthropicProvider; OpenRouter &
 *     local servers stay on OpenAIProvider.
 *  2) Native /v1/messages body: system + tools + rolling user Prompt Caching
 *     (3 ephemeral breakpoints, <=4 total), adjacent tool_result merging,
 *     signed thinking replay, vision base64 conversion.
 *  3) Native Extended Thinking budgets (low/medium/high/off/suppressOnce) +
 *     max_tokens > budget_tokens + temperature omission when thinking active.
 *  4) Native SSE streaming (thinking_delta, signature_delta, text_delta,
 *     input_json_delta, message_start/message_delta cache usage) + SpendGuard
 *     0.1x cache read cost accounting.
 *  5) Full Agent 2-round tool loop preserving thinkingSignature across rounds.
 *  6) 529 retry, 400 thinking self-heal, pre-flight BudgetExceededError, and
 *     native /v1/models discovery. */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createProvider, isAnthropicNativeEndpoint } = require("../dist/providers/factory.js");
const { AnthropicProvider } = require("../dist/providers/anthropic.js");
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
  model: "claude-sonnet-4-20250514",
  baseURL: "https://api.anthropic.com/v1",
  apiKey: "sk-ant-test-key",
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
  // ── 1) Factory dispatch
  {
    assert(isAnthropicNativeEndpoint("https://api.anthropic.com/v1"), "p2-1a: api.anthropic.com detected as Anthropic native");
    assert(!isAnthropicNativeEndpoint("https://openrouter.ai/api/v1"), "p2-1a: openrouter.ai stays OpenAI-compat");
    assert(createProvider(mkCfg({})) instanceof AnthropicProvider, "p2-1b: createProvider returns AnthropicProvider for api.anthropic.com");
    assert(createProvider(mkCfg({ baseURL: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4" })) instanceof OpenAIProvider, "p2-1b: OpenRouter Claude stays on OpenAIProvider");
    assert(createProvider(mkCfg({ baseURL: "http://localhost:11434/v1", model: "qwen3.6" })) instanceof OpenAIProvider, "p2-1b: local server stays on OpenAIProvider");
  }

  // ── 2) Native /v1/messages body: Prompt Caching breakpoints, tool_result merge, thinking replay, vision
  {
    const ant = new AnthropicProvider(mkCfg({ reasoning: { level: "medium" } }));
    const tools = [
      { type: "function", function: { name: "read", description: "Read file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
      { type: "function", function: { name: "edit", description: "Edit file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
    ];
    const msgs = [
      { role: "system", content: "You are CanAgent." },
      { role: "user", content: "Check this screenshot and files.", images: ["data:image/png;base64,iVBORw0KGgo="] },
      {
        role: "assistant",
        content: "Checking both files.",
        thinking: "I should read a.py and b.py first.",
        thinkingSignature: "sig_abc123",
        toolCalls: [
          { id: "toolu_1", name: "read", args: { path: "a.py" } },
          { id: "toolu_2", name: "read", args: { path: "b.py" } },
        ],
      },
      { role: "tool", tool_call_id: "toolu_1", content: "a = 1" },
      { role: "tool", tool_call_id: "toolu_2", content: "b = 2" },
    ];

    const body = JSON.parse(ant.body(msgs, true, tools));
    // Breakpoint #1: last tool
    assert(body.tools.length === 2 && !body.tools[0].cache_control && body.tools[1].cache_control?.type === "ephemeral", "p2-2a: Prompt Cache breakpoint #1 placed on last tool schema");
    assert(body.tools[0].input_schema?.type === "object", "p2-2a: OpenAI function tool converted to Anthropic input_schema");
    // Breakpoint #2: system prompt
    assert(Array.isArray(body.system) && body.system[0].cache_control?.type === "ephemeral" && body.system[0].text === "You are CanAgent.", "p2-2b: Prompt Cache breakpoint #2 placed on system prompt");
    // Breakpoint #3: rolling last user/tool_result turn
    assert(body.messages.length === 3, `p2-2c: two adjacent tool results merged into ONE user message (got ${body.messages.length})`);
    assert(body.messages[0].content.some((b) => b.type === "image" && b.source.type === "base64" && b.source.media_type === "image/png"), "p2-2c: vision data-URL converted to Anthropic base64 image block");
    assert(body.messages[1].content[0].type === "thinking" && body.messages[1].content[0].signature === "sig_abc123", "p2-2d: signed thinking block replayed before tool_use");
    assert(body.messages[1].content.filter((b) => b.type === "tool_use").length === 2, "p2-2d: toolCalls translated to Anthropic tool_use blocks");
    assert(body.messages[2].role === "user" && body.messages[2].content.length === 2 && body.messages[2].content[1].cache_control?.type === "ephemeral", "p2-2e: Prompt Cache breakpoint #3 placed on rolling last user/tool_result block");

    // Extended thinking constraints
    assert(body.thinking?.type === "enabled" && body.thinking.budget_tokens === 6144, "p2-2f: medium reasoning maps to thinking.budget_tokens=6144");
    assert(body.max_tokens > body.thinking.budget_tokens, `p2-2f: max_tokens (${body.max_tokens}) > budget_tokens (${body.thinking.budget_tokens})`);
    assert(body.temperature === undefined, "p2-2f: temperature omitted when Extended Thinking is enabled");

    // Thinking OFF / suppressOnce
    ant.suppressThinkingForNextRequest();
    const bOff = JSON.parse(ant.body([{ role: "user", content: "hi" }], false));
    assert(bOff.thinking === undefined && bOff.temperature === 0.2 && bOff.max_tokens === 4096, "p2-2g: suppressThinkingForNextRequest disables thinking & restores temperature=0.2");

    // Non-thinking Claude 3.5 Haiku
    const haiku = new AnthropicProvider(mkCfg({ model: "claude-3-5-haiku-20241022", reasoning: { level: "high" } }));
    const bHaiku = JSON.parse(haiku.body([{ role: "user", content: "hi" }], false));
    assert(bHaiku.thinking === undefined && bHaiku.temperature === 0.2, "p2-2h: non-thinking Claude 3.5 Haiku omits thinking");
  }

  // ── 3) Native SSE streaming (thinking + signature + text + tool_use + cache usage)
  {
    resetUsage();
    const ant = new AnthropicProvider(mkCfg({}));
    const sseChunks = [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":500,"cache_creation_input_tokens":2000,"cache_read_input_tokens":28000,"output_tokens":1}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Inspecting app.py"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_stream_777"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Reading file now."}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_stream1","name":"read"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"main.py\\"}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":120}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const origFetch = global.fetch;
    let seenHeaders = null;
    let seenUrl = "";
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
      const ch = await ant.chatToolsStream(
        [{ role: "user", content: "read main.py" }],
        [{ type: "function", function: { name: "read", parameters: { type: "object" } } }],
        (d) => (deltas += d),
        (t) => (thinkDeltas += t),
      );
      assert(seenUrl === "https://api.anthropic.com/v1/messages", `p2-3a: posts to native /v1/messages (${seenUrl})`);
      assert(seenHeaders["x-api-key"] === "sk-ant-test-key" && seenHeaders["anthropic-version"] === "2023-06-01", "p2-3a: sends native Anthropic auth/version headers");
      assert(deltas === "Reading file now." && thinkDeltas === "Inspecting app.py", "p2-3b: streamed text & thinking deltas cleanly");
      assert(ch.thinkingSignature === "sig_stream_777", "p2-3c: captured signature_delta onto ChatChoice.thinkingSignature");
      assert(ch.finishReason === "tool_calls" && ch.toolCalls?.length === 1 && ch.toolCalls[0].args.path === "main.py", "p2-3d: assembled streamed tool_use args and mapped stop_reason=tool_use -> tool_calls");
      const u = getUsage();
      assert(u.tokensIn === 30500 && u.cachedTokensIn === 28000 && u.tokensOut === 120, `p2-3e: exact cache usage tracked (in=${u.tokensIn}, cached=${u.cachedTokensIn}, out=${u.tokensOut})`);
      const cachedUsd = estimateSessionUsd(u, "claude-sonnet-4-20250514", "https://api.anthropic.com/v1");
      const uncachedUsd = estimateSessionUsd({ ...u, cachedTokensIn: 0 }, "claude-sonnet-4-20250514", "https://api.anthropic.com/v1");
      assert(cachedUsd < uncachedUsd * 0.25, `p2-3f: SpendGuard reflects >75% prompt-caching cost savings ($${cachedUsd} vs $${uncachedUsd})`);
    } finally {
      global.fetch = origFetch;
      resetUsage();
    }
  }

  // ── 4) Full Agent 2-round loop on AnthropicProvider preserves thinkingSignature
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-ant-"));
    setWorkspace(tmp);
    fs.writeFileSync(path.join(tmp, "hello.txt"), "hello anthropic\n", "utf8");
    const sentBodies = [];
    const origFetch = global.fetch;
    let round = 0;
    global.fetch = async (_url, init) => {
      round++;
      sentBodies.push(JSON.parse(String(init.body)));
      if (round === 1) {
        const sse = [
          'data: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n\n',
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Read hello.txt"}}\n\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_round1"}}\n\n',
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_r1","name":"read"}}\n\n',
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.txt\\"}"}}\n\n',
          'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":20}}\n\n',
        ].join("");
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      const sse2 = [
        'data: {"type":"message_start","message":{"usage":{"input_tokens":20,"cache_read_input_tokens":100,"output_tokens":1}}}\n\n',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"File contains: hello anthropic"}}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":10}}\n\n',
      ].join("");
      return new Response(sse2, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    const ui = {
      assistantStreamStart() { return { onDelta() {}, end() {} }; },
      toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
      warn() {}, approveTool: async () => true, renderMarkdown() {},
    };
    try {
      const ag = new Agent(mkCfg({ plugins: { enabled: false }, subagents: { mode: "explorer" } }), ui);
      await ag.run("read hello.txt");
      assert(sentBodies.length === 2, `p2-4a: Agent completed 2-round native Anthropic loop (rounds=${sentBodies.length})`);
      const r2Msgs = sentBodies[1].messages;
      const asstMsg = r2Msgs.find((m) => m.role === "assistant");
      assert(asstMsg?.content?.[0]?.type === "thinking" && asstMsg?.content?.[0]?.signature === "sig_round1", "p2-4b: Agent round 2 replayed exact thinkingSignature to Anthropic");
      assert(r2Msgs[r2Msgs.length - 1].content[0].type === "tool_result" && r2Msgs[r2Msgs.length - 1].content[0].content.includes("hello anthropic"), "p2-4c: Agent round 2 sent real tool_result block");
      assert(r2Msgs[r2Msgs.length - 1].content[0].cache_control?.type === "ephemeral", "p2-4c: Agent round 2 applied rolling Prompt Cache breakpoint on tool_result");
    } finally {
      global.fetch = origFetch;
      fs.rmSync(tmp, { recursive: true, force: true });
      resetUsage();
    }
  }

  // ── 5) 529 overloaded retry, 400 thinking self-heal, BudgetExceededError, listModels
  {
    const origFetch = global.fetch;
    let calls = 0;
    const bodies = [];
    global.fetch = async (url, init) => {
      if (String(url).endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "claude-sonnet-4-20250514" }, { id: "claude-opus-4-20250514" }] }), { status: 200 });
      }
      calls++;
      bodies.push(JSON.parse(String(init.body)));
      if (calls === 1) return new Response(JSON.stringify({ error: { message: "Overloaded" } }), { status: 529 });
      if (calls === 2) return new Response(JSON.stringify({ error: { message: "thinking is not supported on this model" } }), { status: 400 });
      return new Response(JSON.stringify({ content: [{ type: "text", text: "recovered-ok" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 });
    };
    resetUsage();
    try {
      const ant = new AnthropicProvider(mkCfg({ model: "claude-4-custom-test" }));
      const models = await ant.listModels();
      assert(models.length === 2 && models[0] === "claude-sonnet-4-20250514", "p2-5a: native /v1/models parsed");
      const r = await ant.chat([{ role: "user", content: "hi" }]);
      assert(r.content === "recovered-ok" && calls === 3 && bodies[2].thinking === undefined, "p2-5b: 529 retried + 400 thinking self-healed cleanly");

      // Pre-flight BudgetExceededError
      const overAnt = new AnthropicProvider(mkCfg({ budget: { maxSessionTokens: 10 } }));
      let fetchCount = 0;
      global.fetch = async () => { fetchCount++; return new Response("{}", { status: 200 }); };
      let caught = null;
      try { await overAnt.chat([{ role: "user", content: "hi" }]); } catch (e) { caught = e; }
      assert(caught instanceof BudgetExceededError && fetchCount === 0, "p2-5c: AnthropicProvider enforces SpendGuard BEFORE fetch()");
    } finally {
      global.fetch = origFetch;
      resetUsage();
    }
  }

  console.log(`\nPHASE 2 ANTHROPIC ADAPTER SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
