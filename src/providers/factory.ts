/* Provider factory (Adapter Pattern): dispatches to the optimal native adapter
 * when available, falling back to OpenAIProvider for all OpenAI-compatible
 * cloud and local endpoints. Phase 2 plugs in AnthropicProvider; Phase 3 plugs
 * in GeminiProvider without touching any caller. */
"use strict";
import type { Config } from "../config";
import { OpenAIProvider } from "./openai";
import type { LLMProvider } from "./types";

export function createProvider(cfg: Config): LLMProvider {
  return new OpenAIProvider(cfg);
}

export type { LLMProvider };
