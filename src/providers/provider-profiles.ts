/* Unified Provider Capability & Preset Registry (Phase 1 — zero-bloat single source of truth).
 * Captures verified endpoint URLs, header requirements, model-catalog discovery,
 * and protocol quirks across all cloud and local OpenAI-compatible providers so
 * OpenAIProvider handles every provider cleanly without scattered ad-hoc `if` checks. */
"use strict";
import crypto from "node:crypto";

export type ReasoningEffortMode = "always" | "reasoning-models-only" | "never";

export interface ProviderProfile {
  id: string;
  label: string;
  base: string;
  key: boolean;
  category: "cloud" | "local" | "custom";
  hostPatterns?: RegExp[];
  extraHeaders?: Record<string, string>;
  /** Custom models endpoint URL when `/models` under baseURL is non-standard. */
  modelsUrl?: (baseURL: string) => string;
  /** Custom headers for `/models` (e.g. Anthropic requires x-api-key + anthropic-version). */
  modelsHeaders?: (apiKey: string) => Record<string, string>;
  /** Strip a vendor prefix returned by `/models` (e.g. Google returns `models/gemini-...`). */
  stripModelPrefix?: string;
  /** How `reasoning_effort` should be sent on this cloud provider (local servers ignore this). */
  reasoningEffortMode?: ReasoningEffortMode;
  /** Use `max_completion_tokens` instead of `max_tokens` for reasoning models (OpenAI o1/o3/o4/gpt-5). */
  useMaxCompletionTokensForReasoning?: boolean;
  /** Omit `temperature` on reasoning models (OpenAI o1/o3/o4/gpt-5, Anthropic thinking). */
  omitTemperatureForReasoning?: boolean;
  /** Always include `max_tokens` even on non-tool chat() calls (Anthropic requires it). */
  requireMaxTokensAlways?: boolean;
  /** Normalize tool_call IDs to strict 9-char alphanumeric `[A-Za-z0-9]{9}` (Mistral). */
  strictToolCallIdLen9?: boolean;
  /** Re-send assistant `reasoning_content` alongside `tool_calls` in multi-round turns (DeepSeek/Kimi). */
  resendReasoningContent?: boolean;
  /** Zhipu official cloud API uses `thinking: { type: "disabled" }`. */
  zhipuThinkingField?: boolean;
  /** Provider rejects frequency_penalty / presence_penalty on some or all models. */
  omitPenalties?: boolean;
  /** Strict cloud provider rejects non-standard samplers (`top_k`, `min_p`, `rep_pen`). */
  omitCustomSamplers?: boolean;
  /** Provider does not support OpenAI native tool calling (e.g. Perplexity Sonar). */
  noToolCalls?: boolean;
}

/** Detect OpenAI reasoning models requiring `max_completion_tokens` & no `temperature`. */
export function isOpenAIReasoningModel(model: string): boolean {
  return /(?:^|\/)(?:o[134](?:[-_.]|$)|gpt-5(?:[-_.]|$))/i.test(model.trim());
}

/** Model-agnostic reasoning/thinking model family detector (used on cloud endpoints
 *  with `reasoningEffortMode: "reasoning-models-only"` to avoid 400s on plain models). */
export function isReasoningModelId(model: string): boolean {
  return /(?:^|\/|\b)(?:o[134](?:[-_.]|$)|gpt-5|gpt-oss|harmony|claude[-_.]?(?:3[.-]7|[4-9]|sonnet-4|opus-4|haiku-4)|gemini[-_.]?(?:2\.5|[3-9])|gemma[-_.]?4|deepseek[-_.]?(?:r\d|reasoner|v3\.[12])|qwen[-_.]?3|qwq|glm[-_.]?(?:4\.[5-9]|[5-9]|z1)|kimi[-_.]?k2|minimax[-_.]?m[123]|grok[-_.]?(?:3-mini|[4-9])|magistral|nemotron|thinking|reason)/i.test(
    model.trim(),
  );
}

/** Deterministic 9-char alphanumeric tool_call ID normalizer for Mistral AI
 *  (preserves valid 9-char `[A-Za-z0-9]{9}` IDs verbatim; maps any other ID
 *  deterministically so assistant.tool_calls[].id and tool.tool_call_id match). */
export function normalizeMistralToolId(rawId: string, fallbackIdx = 0): string {
  const s = String(rawId || "").trim();
  if (/^[A-Za-z0-9]{9}$/.test(s)) return s;
  const seed = s || `call_${fallbackIdx}`;
  const hex = crypto.createHash("sha256").update(seed).digest("hex");
  return hex.slice(0, 9);
}

export const PROVIDER_PRESETS: readonly ProviderProfile[] = [
  {
    id: "openai",
    label: "OpenAI",
    base: "https://api.openai.com/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.openai\.com$/i],
    reasoningEffortMode: "reasoning-models-only",
    useMaxCompletionTokensForReasoning: true,
    omitTemperatureForReasoning: true,
    omitCustomSamplers: true,
  },
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    base: "https://api.anthropic.com/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.anthropic\.com$/i],
    modelsHeaders: (apiKey) => ({
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    }),
    reasoningEffortMode: "reasoning-models-only",
    omitTemperatureForReasoning: true,
    requireMaxTokensAlways: true,
    omitPenalties: true,
    omitCustomSamplers: true,
  },
  {
    id: "google",
    label: "Google (Gemini)",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    key: true,
    category: "cloud",
    hostPatterns: [/googleapis\.com$/i],
    stripModelPrefix: "models/",
    reasoningEffortMode: "reasoning-models-only",
    omitPenalties: true,
    omitCustomSamplers: true,
  },
  {
    id: "groq",
    label: "Groq",
    base: "https://api.groq.com/openai/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.groq\.com$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    base: "https://openrouter.ai/api/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)openrouter\.ai$/i],
    extraHeaders: {
      "HTTP-Referer": "https://canagent.dev",
      "X-Title": "CanAgent",
    },
    reasoningEffortMode: "reasoning-models-only",
  },
  {
    id: "together",
    label: "Together AI",
    base: "https://api.together.xyz/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.together\.xyz$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    base: "https://api.deepseek.com/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.deepseek\.com$/i],
    reasoningEffortMode: "never",
    resendReasoningContent: true,
    omitCustomSamplers: true,
  },
  {
    id: "mistral",
    label: "Mistral AI",
    base: "https://api.mistral.ai/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.mistral\.ai$/i],
    reasoningEffortMode: "never",
    strictToolCallIdLen9: true,
    omitCustomSamplers: true,
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    base: "https://api.x.ai/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.x\.ai$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    base: "https://api.fireworks.ai/inference/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.fireworks\.ai$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "cerebras",
    label: "Cerebras",
    base: "https://api.cerebras.ai/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.cerebras\.ai$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "moonshot",
    label: "Moonshot (Kimi)",
    base: "https://api.moonshot.ai/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.moonshot\.(?:ai|cn)$/i],
    reasoningEffortMode: "never",
    resendReasoningContent: true,
    omitCustomSamplers: true,
  },
  {
    id: "minimax",
    label: "MiniMax (Global)",
    base: "https://api.minimax.io/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.minimax\.io$/i],
    reasoningEffortMode: "never",
    omitCustomSamplers: true,
  },
  {
    id: "minimax-cn",
    label: "MiniMax (China)",
    base: "https://api.minimaxi.com/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.minimaxi\.com$/i],
    reasoningEffortMode: "never",
    omitCustomSamplers: true,
  },
  {
    id: "qwen-intl",
    label: "Alibaba Qwen (DashScope Global)",
    base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)dashscope-intl\.aliyuncs\.com$/i],
    reasoningEffortMode: "never",
    omitCustomSamplers: true,
  },
  {
    id: "qwen",
    label: "Alibaba Qwen (DashScope China)",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)dashscope\.aliyuncs\.com$/i],
    reasoningEffortMode: "never",
    omitCustomSamplers: true,
  },
  {
    id: "zai",
    label: "Z.AI (GLM Global)",
    base: "https://api.z.ai/api/paas/v4",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.z\.ai$/i],
    reasoningEffortMode: "never",
    zhipuThinkingField: true,
    omitCustomSamplers: true,
  },
  {
    id: "glm",
    label: "Zhipu (GLM China)",
    base: "https://open.bigmodel.cn/api/paas/v4",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)open\.bigmodel\.cn$/i],
    reasoningEffortMode: "never",
    zhipuThinkingField: true,
    omitCustomSamplers: true,
  },
  {
    id: "huggingface",
    label: "Hugging Face",
    base: "https://router.huggingface.co/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)router\.huggingface\.co$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "deepinfra",
    label: "DeepInfra",
    base: "https://api.deepinfra.com/v1/openai",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.deepinfra\.com$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "sambanova",
    label: "SambaNova",
    base: "https://api.sambanova.ai/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.sambanova\.ai$/i],
    reasoningEffortMode: "never",
    omitCustomSamplers: true,
  },
  {
    id: "hyperbolic",
    label: "Hyperbolic",
    base: "https://api.hyperbolic.xyz/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.hyperbolic\.xyz$/i],
    reasoningEffortMode: "never",
    omitCustomSamplers: true,
  },
  {
    id: "novita",
    label: "Novita AI",
    base: "https://api.novita.ai/v3/openai",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.novita\.ai$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "nvidia",
    label: "NVIDIA (NIM)",
    base: "https://integrate.api.nvidia.com/v1",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)integrate\.api\.nvidia\.com$/i],
    reasoningEffortMode: "reasoning-models-only",
    omitCustomSamplers: true,
  },
  {
    id: "github",
    label: "GitHub Models",
    base: "https://models.github.ai/inference",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)models\.github\.ai$/i],
    modelsUrl: () => "https://models.github.ai/catalog/models",
    reasoningEffortMode: "reasoning-models-only",
    useMaxCompletionTokensForReasoning: true,
    omitTemperatureForReasoning: true,
    omitCustomSamplers: true,
  },
  {
    id: "perplexity",
    label: "Perplexity (Chat only — no tool_calls)",
    base: "https://api.perplexity.ai",
    key: true,
    category: "cloud",
    hostPatterns: [/(?:^|\.)api\.perplexity\.ai$/i],
    reasoningEffortMode: "never",
    omitCustomSamplers: true,
    noToolCalls: true,
  },
  { id: "ollama", label: "Ollama", base: "http://localhost:11434/v1", key: false, category: "local" },
  { id: "lmstudio", label: "LM Studio", base: "http://localhost:1234/v1", key: false, category: "local" },
  { id: "koboldcpp", label: "KoboldCpp", base: "http://127.0.0.1:5001/v1", key: false, category: "local" },
  { id: "vllm", label: "vLLM", base: "http://localhost:8000/v1", key: false, category: "local" },
  { id: "llamacpp", label: "llama.cpp", base: "http://localhost:8080/v1", key: false, category: "local" },
  { id: "jan", label: "Jan", base: "http://localhost:1337/v1", key: false, category: "local" },
  { id: "custom", label: "Custom", base: "", key: false, category: "custom" },
];

export function resolveProviderProfile(baseURL: string): ProviderProfile | null {
  if (!baseURL) return null;
  let host = "";
  try {
    host = new URL(baseURL).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const p of PROVIDER_PRESETS) {
    if (p.hostPatterns?.some((re) => re.test(host))) return p;
  }
  return null;
}
