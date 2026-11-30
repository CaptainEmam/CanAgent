/* Phase 1 Multi-Provider Compatibility & Universal 400 Self-Heal Suite (2026-11-30):
 * Covers all 33 presets in PROVIDER_PRESETS + ui/app.js sync, OpenAI reasoning
 * (max_completion_tokens & no temperature), Anthropic /models headers & max_tokens,
 * DeepSeek reasoning_content pass-through, Mistral 9-char tool_call IDs, Gemini
 * thought_signature & models/ prefix, GitHub Models /catalog/models array parsing,
 * OpenRouter headers, Z.AI / Zhipu thinking toggle, Universal 400 Self-Heal,
 * prompt-cache SpendGuard discount, and createProvider factory. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
  PROVIDER_PRESETS,
  resolveProviderProfile,
  normalizeMistralToolId,
} = require("../dist/providers/provider-profiles.js");
const { createProvider } = require("../dist/providers/factory.js");
const { OpenAIProvider, getUsage, resetUsage } = require("../dist/providers/openai.js");
const { estimateSessionUsd } = require("../dist/providers/spend-guard.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const ROOT = path.resolve(__dirname, "..");

const mkCfg = (overrides) => ({
  model: "gpt-4o",
  baseURL: "https://api.openai.com/v1",
  apiKey: "test-key",
  maxIterations: 5,
  requestTimeoutMs: 10_000,
  maxTokens: null,
  contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" },
  autoSession: false,
  workspace: "",
  ...overrides,
});

(async () => {
  // ── 1) PROVIDER_PRESETS synced with ui/app.js + verified URLs
  {
    const uiSrc = fs.readFileSync(path.join(ROOT, "ui", "app.js"), "utf8");
    let parseOk = true;
    try { new vm.Script(uiSrc, { filename: "ui/app.js" }); } catch { parseOk = false; }
    assert(parseOk, "p1-1a: ui/app.js parses cleanly after PROVIDERS update");

    const deepinfra = PROVIDER_PRESETS.find((p) => p.id === "deepinfra");
    assert(deepinfra && deepinfra.base === "https://api.deepinfra.com/v1/openai", "p1-1b: DeepInfra fixed to /v1/openai");
    assert(PROVIDER_PRESETS.some((p) => p.id === "zai" && p.base === "https://api.z.ai/api/paas/v4"), "p1-1b: Z.AI global preset present");
    assert(PROVIDER_PRESETS.some((p) => p.id === "qwen-intl" && p.base.includes("dashscope-intl")), "p1-1b: Alibaba DashScope Global preset present");
    assert(PROVIDER_PRESETS.some((p) => p.id === "minimax" && p.base === "https://api.minimax.io/v1"), "p1-1b: MiniMax Global preset present");
    assert(PROVIDER_PRESETS.some((p) => p.id === "minimax-cn" && p.base === "https://api.minimaxi.com/v1"), "p1-1b: MiniMax China preset present");
    for (const p of PROVIDER_PRESETS) {
      if (p.base) {
        assert(uiSrc.includes(`"${p.base}"`), `p1-1c: ui/app.js contains preset baseURL for ${p.id}`);
      }
    }
  }

  // ── 2) OpenAI reasoning (o3-mini / gpt-5) vs standard (gpt-4o)
  {
    const o3 = new OpenAIProvider(mkCfg({ model: "o3-mini", baseURL: "https://api.openai.com/v1" }));
    const bO3 = JSON.parse(o3["body"]([{ role: "user", content: "hi" }], false, [{ type: "function", function: { name: "read", parameters: {} } }]));
    assert(bO3.max_completion_tokens === 8192 && bO3.max_tokens === undefined, "p1-2a: OpenAI o3-mini uses max_completion_tokens (not max_tokens)");
    assert(bO3.temperature === undefined, "p1-2a: OpenAI o3-mini omits temperature");
    assert(bO3.reasoning_effort === "medium", "p1-2a: OpenAI o3-mini keeps reasoning_effort");

    const gpt4o = new OpenAIProvider(mkCfg({ model: "gpt-4o", baseURL: "https://api.openai.com/v1" }));
    const b4o = JSON.parse(gpt4o["body"]([{ role: "user", content: "hi" }], false, [{ type: "function", function: { name: "read", parameters: {} } }]));
    assert(b4o.max_tokens === 8192 && b4o.max_completion_tokens === undefined, "p1-2b: OpenAI gpt-4o uses max_tokens");
    assert(b4o.temperature === 0.2, "p1-2b: OpenAI gpt-4o keeps temperature=0.2");
    assert(b4o.reasoning_effort === undefined, "p1-2b: OpenAI gpt-4o omits reasoning_effort (no wasted 400)");
  }

  // ── 3) Anthropic headers on /models, required max_tokens on chat(), no temperature conflict
  {
    const ant = new OpenAIProvider(mkCfg({ model: "claude-sonnet-4-20250514", baseURL: "https://api.anthropic.com/v1", apiKey: "sk-ant-test" }));
    const bAntChat = JSON.parse(ant["body"]([{ role: "user", content: "title" }], false));
    assert(bAntChat.max_tokens === 4096, "p1-3a: Anthropic non-tool chat() includes required max_tokens");
    assert(bAntChat.temperature === undefined, "p1-3a: Anthropic with reasoning_effort omits temperature");

    const origFetch = global.fetch;
    let seenHeaders = null;
    let seenUrl = "";
    global.fetch = async (url, init) => {
      seenUrl = String(url);
      seenHeaders = init?.headers || {};
      return new Response(JSON.stringify({ data: [{ id: "claude-sonnet-4-20250514" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      const models = await ant.listModels();
      assert(seenUrl === "https://api.anthropic.com/v1/models", `p1-3b: Anthropic listModels URL correct (${seenUrl})`);
      assert(seenHeaders["x-api-key"] === "sk-ant-test" && seenHeaders["anthropic-version"] === "2023-06-01", "p1-3b: Anthropic listModels sends x-api-key & anthropic-version");
      assert(models.length === 1 && models[0] === "claude-sonnet-4-20250514", "p1-3b: Anthropic models parsed");
    } finally {
      global.fetch = origFetch;
    }
  }

  // ── 4) DeepSeek Reasoner echoes reasoning_content on tool rounds & omits reasoning_effort
  {
    const ds = new OpenAIProvider(mkCfg({ model: "deepseek-reasoner", baseURL: "https://api.deepseek.com/v1" }));
    const bDs = JSON.parse(
      ds["body"](
        [
          { role: "user", content: "fix bug" },
          { role: "assistant", content: "", thinking: "Let me check app.py first.", toolCalls: [{ id: "tc1", name: "read", args: { path: "app.py" } }] },
          { role: "tool", tool_call_id: "tc1", content: "print(1)" },
        ],
        false,
        [{ type: "function", function: { name: "read", parameters: {} } }],
      ),
    );
    assert(bDs.reasoning_effort === undefined, "p1-4a: DeepSeek omits reasoning_effort");
    assert(bDs.messages[1].reasoning_content === "Let me check app.py first.", "p1-4b: DeepSeek echoes reasoning_content on assistant tool_calls message");
  }

  // ── 5) Mistral strict 9-char alphanumeric tool_call IDs (deterministic 1-to-1 match)
  {
    const mis = new OpenAIProvider(mkCfg({ model: "mistral-large-latest", baseURL: "https://api.mistral.ai/v1" }));
    const bMis = JSON.parse(
      mis["body"](
        [
          { role: "user", content: "read file" },
          { role: "assistant", content: "", toolCalls: [{ id: "call_0", name: "read", args: { path: "a.py" } }, { id: "AbCdEf123", name: "list", args: {} }] },
          { role: "tool", tool_call_id: "call_0", content: "ok" },
          { role: "tool", tool_call_id: "AbCdEf123", content: "ok2" },
        ],
        false,
      ),
    );
    const id0 = bMis.messages[1].tool_calls[0].id;
    const id1 = bMis.messages[1].tool_calls[1].id;
    assert(/^[A-Za-z0-9]{9}$/.test(id0) && bMis.messages[2].tool_call_id === id0, `p1-5a: Mistral normalizes call_0 -> 9-char matched ID (${id0})`);
    assert(id1 === "AbCdEf123" && bMis.messages[3].tool_call_id === "AbCdEf123", "p1-5b: Mistral preserves already-valid 9-char IDs verbatim");
    assert(bMis.reasoning_effort === undefined, "p1-5c: Mistral omits reasoning_effort");
    assert(normalizeMistralToolId("call_0") === id0, "p1-5d: normalizeMistralToolId is deterministic");
  }

  // ── 6) Google Gemini: strips models/ prefix + preserves thought_signature extra_content
  {
    const gem = new OpenAIProvider(mkCfg({ model: "gemini-3-pro", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai" }));
    const origFetch = global.fetch;
    global.fetch = async (url) => {
      if (String(url).endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "models/gemini-2.5-pro" }, { id: "models/gemini-3-pro" }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: "",
              tool_calls: [{ id: "g1", function: { name: "read", arguments: '{"path":"a.py"}' }, extra_content: { google: { thought_signature: "sig-xyz-999" } } }],
            },
            finish_reason: "tool_calls",
          }],
        }),
        { status: 200 },
      );
    };
    try {
      const models = await gem.listModels();
      assert(models[0] === "gemini-2.5-pro" && models[1] === "gemini-3-pro", `p1-6a: Gemini listModels strips models/ prefix (${JSON.stringify(models)})`);
      const ch = await gem.chatTools([{ role: "user", content: "hi" }], [{ type: "function", function: { name: "read", parameters: {} } }]);
      assert(ch.toolCalls?.[0]?.extraContent?.google?.thought_signature === "sig-xyz-999", "p1-6b: Gemini chatTools captures extra_content.google.thought_signature");
      const nextBody = JSON.parse(gem["body"]([{ role: "user", content: "hi" }, { role: "assistant", content: "", toolCalls: ch.toolCalls }, { role: "tool", tool_call_id: "g1", content: "ok" }], false));
      assert(nextBody.messages[1].tool_calls[0].extra_content?.google?.thought_signature === "sig-xyz-999", "p1-6c: Gemini body() echoes extra_content.google.thought_signature on next round");
    } finally {
      global.fetch = origFetch;
    }
  }

  // ── 7) GitHub Models /catalog/models array parsing + OpenRouter headers + Z.AI thinking
  {
    const gh = new OpenAIProvider(mkCfg({ model: "openai/gpt-4o", baseURL: "https://models.github.ai/inference" }));
    const origFetch = global.fetch;
    let seenUrl = "";
    global.fetch = async (url) => {
      seenUrl = String(url);
      return new Response(JSON.stringify([{ id: "openai/gpt-4o" }, { id: "meta/llama-3.3-70b" }]), { status: 200 });
    };
    try {
      const models = await gh.listModels();
      assert(seenUrl === "https://models.github.ai/catalog/models", `p1-7a: GitHub Models uses /catalog/models (${seenUrl})`);
      assert(models.length === 2 && models[0] === "openai/gpt-4o", "p1-7a: GitHub Models parses bare JSON array");
    } finally {
      global.fetch = origFetch;
    }

    const or = new OpenAIProvider(mkCfg({ model: "anthropic/claude-sonnet-4", baseURL: "https://openrouter.ai/api/v1" }));
    const orHeaders = or["headers"]();
    assert(orHeaders["HTTP-Referer"] === "https://canagent.dev" && orHeaders["X-Title"] === "CanAgent", "p1-7b: OpenRouter sets attribution headers");

    const zai = new OpenAIProvider(mkCfg({ model: "glm-4.7", baseURL: "https://api.z.ai/api/paas/v4", reasoning: { level: "off" } }));
    const bZai = JSON.parse(zai["body"]([{ role: "user", content: "hi" }], false));
    assert(bZai.thinking && bZai.thinking.type === "disabled", "p1-7c: Z.AI global sends thinking:{type:'disabled'} when reasoning=off");
    assert(resolveProviderProfile("https://api.z.ai/api/paas/v4")?.id === "zai", "p1-7c: Z.AI profile resolved");
  }

  // ── 8) Universal 400 Self-Heal: max_completion_tokens, max_tokens clamp, single-quoted temperature
  {
    const origFetch = global.fetch;
    const sentBodies = [];
    let callNum = 0;
    global.fetch = async (_url, init) => {
      callNum++;
      sentBodies.push(JSON.parse(String(init.body)));
      if (callNum === 1) {
        return new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }), { status: 400 });
      }
      if (callNum === 2) {
        return new Response(JSON.stringify({ error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model." } }), { status: 400 });
      }
      if (callNum === 3) {
        return new Response(JSON.stringify({ error: { message: "max_completion_tokens must be <= 4096" } }), { status: 400 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: "healed-ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800 } } }), { status: 200 });
    };
    resetUsage();
    try {
      const p = new OpenAIProvider(mkCfg({ model: "custom-strict-model", baseURL: "https://proxy.example.com/v1", maxTokens: 8192 }));
      const r = await p.chat([{ role: "user", content: "hi" }]);
      assert(r.content === "healed-ok", "p1-8a: Universal 400 self-heal survived 3 different strict-cloud rejections");
      assert(sentBodies[1].max_completion_tokens === 8192 && sentBodies[1].max_tokens === undefined, "p1-8b: auto-converted max_tokens -> max_completion_tokens");
      assert(sentBodies[2].temperature === undefined, "p1-8c: auto-stripped single-quoted 'temperature'");
      assert(sentBodies[3].max_completion_tokens === 4096, "p1-8d: auto-clamped max_completion_tokens to 4096");
      const u = getUsage();
      assert(u.cachedTokensIn === 800, `p1-8e: cached_tokens captured into USAGE.cachedTokensIn (got ${u.cachedTokensIn})`);
      const discounted = estimateSessionUsd({ requests: 1, retries: 0, tokensIn: 1_000_000, tokensOut: 0, cachedTokensIn: 800_000 }, "gpt-4o", "https://api.openai.com/v1");
      const full = estimateSessionUsd({ requests: 1, retries: 0, tokensIn: 1_000_000, tokensOut: 0, cachedTokensIn: 0 }, "gpt-4o", "https://api.openai.com/v1");
      assert(discounted < full * 0.5, `p1-8f: SpendGuard applies prompt-cache discount ($${discounted} < 50% of $${full})`);
    } finally {
      global.fetch = origFetch;
      resetUsage();
    }
  }

  // ── 9) createProvider factory returns valid LLMProvider
  {
    const p = createProvider(mkCfg({}));
    assert(typeof p.chat === "function" && typeof p.chatToolsStream === "function" && typeof p.listModels === "function", "p1-9: createProvider returns valid LLMProvider");
  }

  console.log(`\nPHASE 1 PROVIDERS SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
