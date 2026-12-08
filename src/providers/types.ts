/* Shared LLMProvider contract implemented by OpenAIProvider (and upcoming
 * native AnthropicProvider / GeminiProvider adapters in Phases 2 & 3). */
"use strict";
import type { ChatChoice, ChatMessage } from "./openai";
import type { ToolCallStreamDelta } from "../agent/tool-stream-diff";

export interface LLMProvider {
  chat(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatChoice>;
  chatStream(
    messages: ChatMessage[],
    onToken: (delta: string) => void,
    signal?: AbortSignal,
    onThinkingDelta?: (delta: string) => void,
  ): Promise<ChatChoice>;
  chatAuto(
    messages: ChatMessage[],
    onToken: (delta: string) => void,
    signal?: AbortSignal,
    onThinkingDelta?: (delta: string) => void,
  ): Promise<ChatChoice>;
  chatTools(messages: ChatMessage[], tools: object[], signal?: AbortSignal): Promise<ChatChoice>;
  chatToolsStream(
    messages: ChatMessage[],
    tools: object[],
    onDelta: (delta: string) => void,
    onThinkingDelta: (delta: string) => void,
    signal?: AbortSignal,
    onToolCallDelta?: (slot: ToolCallStreamDelta) => void,
  ): Promise<ChatChoice>;
  listModels(): Promise<string[]>;
  suppressThinkingForNextRequest(): void;
  setTemperatureForNextRequest(t: number): void;
  /** Optional one-shot hint forcing the next tool-enabled request to emit a tool call
   *  (`tool_choice: "required"` on OpenAI-compatible backends, auto-falling back to
   *  `"auto"` if rejected with HTTP 400). Used after dropped-tool-call intent replies
   *  and advisory redirects so local/cloud models actually execute the fix. */
  requireToolChoiceForNextRequest?(): void;
  resetOneShots(): void;
}
