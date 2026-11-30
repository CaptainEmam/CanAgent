/* Provider factory (Adapter Pattern): dispatches to the optimal native adapter
 * when talking directly to a first-party API (Anthropic `/v1/messages` with
 * Prompt Caching & native Extended Thinking; Google Gemini `v1beta` with native
 * `thinkingConfig`, `thoughtSignature`, & `cachedContentTokenCount`), falling
 * back to OpenAIProvider for all other OpenAI-compatible cloud and local endpoints. */
"use strict";
import type { Config } from "../config";
import { AnthropicProvider } from "./anthropic";
import { GeminiProvider } from "./gemini";
import { OpenAIProvider } from "./openai";
import type { LLMProvider } from "./types";

export function isAnthropicNativeEndpoint(baseURL: string): boolean {
  if (!baseURL) return false;
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    return /(?:^|\.)api\.anthropic\.com$/i.test(host);
  } catch {
    return false;
  }
}

export function isGeminiNativeEndpoint(baseURL: string): boolean {
  if (!baseURL) return false;
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    return /(?:^|\.)generativelanguage\.googleapis\.com$/i.test(host);
  } catch {
    return false;
  }
}

export function createProvider(cfg: Config): LLMProvider {
  if (isAnthropicNativeEndpoint(cfg.baseURL)) {
    return new AnthropicProvider(cfg);
  }
  if (isGeminiNativeEndpoint(cfg.baseURL)) {
    return new GeminiProvider(cfg);
  }
  return new OpenAIProvider(cfg);
}

export type { LLMProvider };
