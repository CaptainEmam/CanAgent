/* Native Anthropic Messages API Adapter (`/v1/messages`) — Phase 2.
 * Replaces OpenAI-compatibility limitations when talking directly to api.anthropic.com:
 *  - Automatic Prompt Caching (`cache_control: { type: "ephemeral" }`) on up to 3
 *    breakpoints: (1) last tool schema, (2) system prompt, (3) rolling last user turn
 *    → up to 85–90% input token cost reduction + faster TTFT on multi-round coding turns.
 *  - Native Extended Thinking (`thinking: { type: "enabled", budget_tokens }`) with
 *    exact `signature` preservation across multi-turn `tool_use` / `tool_result` loops.
 *  - Native `x-api-key` + `anthropic-version: 2023-06-01` headers on `/v1/messages`
 *    and `/v1/models`, plus native cache-read usage accounting feeding SpendGuard. */
"use strict";
import type { ToolCallStreamDelta } from "../agent/tool-stream-diff";
import type { Config } from "../config";
import {
  ProviderError,
  getUsage,
  recordUsageDelta,
  type ChatChoice,
  type ChatMessage,
  type NativeToolCall,
} from "./openai";
import { assertWithinBudget, BudgetExceededError } from "./spend-guard";
import type { LLMProvider } from "./types";

const ANTHROPIC_VERSION = "2023-06-01";
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504, 529]);

/** Claude models that support native Extended Thinking (`thinking.budget_tokens`). */
export function isAnthropicThinkingModel(model: string): boolean {
  return /claude[-_.]?(?:3[.-]7|[4-9]|sonnet-4|opus-4|haiku-4)/i.test(model.trim());
}

type AnthropicContentBlock =
  | { type: "text"; text: string; cache_control?: { type: "ephemeral" } }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; cache_control?: { type: "ephemeral" } }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string } };

interface AnthropicWireMessage {
  role: "user" | "assistant";
  content: AnthropicContentBlock[];
}

interface AnthropicToolDef {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
  cache_control?: { type: "ephemeral" };
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

function parseDataUrlImage(url: string): AnthropicContentBlock {
  const m = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url.trim());
  if (m) {
    return {
      type: "image",
      source: { type: "base64", media_type: m[1].toLowerCase(), data: m[2].trim() },
    };
  }
  return { type: "image", source: { type: "url", url } };
}

function mapStopReason(stopReason: string | null | undefined): string | null {
  if (!stopReason) return null;
  if (stopReason === "tool_use") return "tool_calls";
  if (stopReason === "max_tokens") return "length";
  if (stopReason === "end_turn" || stopReason === "stop_sequence") return "stop";
  return stopReason;
}

export class AnthropicProvider implements LLMProvider {
  private suppressThinkingOnce = false;
  private temperatureOnce: number | null = null;
  private static thinkingBlockedModels = new Set<string>();

  constructor(private cfg: Config) {}

  suppressThinkingForNextRequest(): void {
    this.suppressThinkingOnce = true;
  }

  setTemperatureForNextRequest(t: number): void {
    this.temperatureOnce = t;
  }

  resetOneShots(): void {
    this.suppressThinkingOnce = false;
    this.temperatureOnce = null;
  }

  private apiBase(): string {
    const clean = (this.cfg.baseURL || "https://api.anthropic.com/v1").replace(/\/+$/, "");
    return /\/v\d+$/i.test(clean) ? clean : `${clean}/v1`;
  }

  private messagesEndpoint(): string {
    return `${this.apiBase()}/messages`;
  }

  private modelsEndpoint(): string {
    return `${this.apiBase()}/models`;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      "Content-Type": "application/json",
      "anthropic-version": ANTHROPIC_VERSION,
    };
    if (this.cfg.apiKey) h["x-api-key"] = this.cfg.apiKey;
    return h;
  }

  private modelKey(): string {
    return `${this.apiBase().toLowerCase()}::${(this.cfg.model || "").trim().toLowerCase()}`;
  }

  private convertTools(tools?: object[]): AnthropicToolDef[] | undefined {
    if (!tools || !tools.length) return undefined;
    const out: AnthropicToolDef[] = [];
    for (const raw of tools) {
      const t = raw as {
        type?: string;
        function?: { name?: string; description?: string; parameters?: Record<string, unknown> };
        name?: string;
        description?: string;
        input_schema?: Record<string, unknown>;
      };
      if (t.function?.name) {
        out.push({
          name: t.function.name,
          ...(t.function.description ? { description: t.function.description } : {}),
          input_schema: t.function.parameters ?? { type: "object", properties: {} },
        });
      } else if (t.name) {
        out.push({
          name: t.name,
          ...(t.description ? { description: t.description } : {}),
          input_schema: t.input_schema ?? { type: "object", properties: {} },
        });
      }
    }
    if (!out.length) return undefined;
    // Prompt Cache Breakpoint #1: cache entire tool schema prefix
    out[out.length - 1].cache_control = { type: "ephemeral" };
    return out;
  }

  /** Build native Anthropic `/v1/messages` JSON body with Prompt Caching breakpoints
   *  and native Extended Thinking configuration. */
  body(messages: ChatMessage[], stream: boolean, tools?: object[]): string {
    const systemParts: string[] = [];
    const nonSystem: ChatMessage[] = [];
    for (const m of messages) {
      if (m.role === "system") {
        if (m.content && m.content.trim()) systemParts.push(m.content);
      } else {
        nonSystem.push(m);
      }
    }

    // Vision law parity: attach images ONLY on the LAST message carrying them.
    let lastImaged = -1;
    for (let i = nonSystem.length - 1; i >= 0; i--) {
      if (nonSystem[i].images?.length) {
        lastImaged = i;
        break;
      }
    }

    const wire: AnthropicWireMessage[] = [];
    const pushMerged = (role: "user" | "assistant", blocks: AnthropicContentBlock[]) => {
      if (!blocks.length) return;
      const prev = wire[wire.length - 1];
      if (prev && prev.role === role) {
        prev.content.push(...blocks);
      } else {
        wire.push({ role, content: [...blocks] });
      }
    };

    for (let i = 0; i < nonSystem.length; i++) {
      const m = nonSystem[i];
      if (m.role === "user") {
        const blocks: AnthropicContentBlock[] = [];
        if (m.content && m.content.trim()) {
          blocks.push({ type: "text", text: m.content });
        }
        if (i === lastImaged && m.images?.length) {
          for (const img of m.images) blocks.push(parseDataUrlImage(img));
        }
        if (!blocks.length) blocks.push({ type: "text", text: " " });
        pushMerged("user", blocks);
      } else if (m.role === "tool") {
        pushMerged("user", [
          {
            type: "tool_result",
            tool_use_id: m.tool_call_id || `call_${i}`,
            content: m.content || "(empty)",
          },
        ]);
      } else if (m.role === "assistant") {
        const blocks: AnthropicContentBlock[] = [];
        // Multi-turn interleaved thinking: replay signed thinking block before tool_use
        if (m.thinking && m.thinkingSignature) {
          blocks.push({
            type: "thinking",
            thinking: m.thinking,
            signature: m.thinkingSignature,
          });
        }
        if (m.content && m.content.trim()) {
          blocks.push({ type: "text", text: m.content });
        }
        if (m.toolCalls?.length) {
          for (const tc of m.toolCalls) {
            blocks.push({
              type: "tool_use",
              id: tc.id,
              name: tc.name,
              input: tc.args ?? {},
            });
          }
        }
        if (!blocks.length) blocks.push({ type: "text", text: " " });
        pushMerged("assistant", blocks);
      }
    }

    // Anthropic requires the conversation to begin with a `user` message.
    if (!wire.length || wire[0].role !== "user") {
      wire.unshift({ role: "user", content: [{ type: "text", text: "Continue." }] });
    }

    // Prompt Cache Breakpoint #3 (rolling): cache conversation history up to the
    // latest user/tool-result message so every next round reads prior turns at 0.1× cost.
    if (wire.length >= 2) {
      for (let i = wire.length - 1; i >= 0; i--) {
        if (wire[i].role === "user" && wire[i].content.length > 0) {
          const lastBlock = wire[i].content[wire[i].content.length - 1];
          if (lastBlock.type === "text" || lastBlock.type === "tool_result") {
            lastBlock.cache_control = { type: "ephemeral" };
          }
          break;
        }
      }
    }

    const anthropicTools = this.convertTools(tools);
    const reasoningLevel = this.cfg.reasoning?.level ?? this.cfg.reasoningEffort ?? "medium";
    const suppressOnce = this.suppressThinkingOnce;
    this.suppressThinkingOnce = false;
    const tempOnce = this.temperatureOnce;
    this.temperatureOnce = null;

    const enableThinking =
      !suppressOnce &&
      reasoningLevel !== "off" &&
      isAnthropicThinkingModel(this.cfg.model) &&
      !AnthropicProvider.thinkingBlockedModels.has(this.modelKey());

    const thinkingBudget =
      reasoningLevel === "high" ? 16384 : reasoningLevel === "low" ? 2048 : 6144;

    const baseCap = tools
      ? (this.cfg.maxTokens ?? this.cfg.nativeMaxTokens ?? 8192)
      : (this.cfg.maxTokens ?? 4096);
    // Anthropic strictly requires max_tokens > thinking.budget_tokens
    const maxTokens = enableThinking ? Math.max(baseCap, thinkingBudget + 4096) : baseCap;

    const payload: Record<string, unknown> = {
      model: this.cfg.model,
      max_tokens: maxTokens,
      messages: wire,
      stream,
    };

    if (systemParts.length > 0) {
      // Prompt Cache Breakpoint #2: cache system prompt
      payload.system = [
        {
          type: "text",
          text: systemParts.join("\n\n"),
          cache_control: { type: "ephemeral" },
        },
      ];
    }

    if (anthropicTools) {
      payload.tools = anthropicTools;
      payload.tool_choice = { type: "auto" };
    }

    if (enableThinking) {
      payload.thinking = { type: "enabled", budget_tokens: thinkingBudget };
      // Anthropic forbids non-1.0 temperature when extended thinking is active
    } else if (tempOnce !== null) {
      payload.temperature = tempOnce;
    } else if (this.cfg.samplingMode !== "server") {
      if (typeof this.cfg.temperature === "number") payload.temperature = this.cfg.temperature;
      else if (this.cfg.samplingMode !== "manual") payload.temperature = 0.2;
      if (typeof this.cfg.topP === "number") payload.top_p = this.cfg.topP;
    }

    return JSON.stringify(payload);
  }

  private noteUsage(u: AnthropicUsage | undefined): number | undefined {
    if (!u) return undefined;
    const baseIn = Number(u.input_tokens) || 0;
    const cacheCreate = Number(u.cache_creation_input_tokens) || 0;
    const cacheRead = Number(u.cache_read_input_tokens) || 0;
    const out = Number(u.output_tokens) || 0;
    const totalIn = baseIn + cacheCreate + cacheRead;
    recordUsageDelta({ tokensIn: totalIn, tokensOut: out, cachedTokensIn: cacheRead });
    return totalIn > 0 ? totalIn : undefined;
  }

  private backoffDelay(attempt: number): number {
    const base = Math.max(100, this.cfg.retryBaseMs ?? 800);
    const exp = Math.min(base * 2 ** attempt, 20_000);
    return Math.round(exp * (0.5 + Math.random() * 0.5));
  }

  private linkAbort(signal: AbortSignal | undefined, controller: AbortController, onAbort: () => void): void {
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  }

  private sleepAbortable(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new ProviderError("aborted during backoff (user stop)", 0));
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async fetchWithRetry(
    bodyStr: string,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<Response> {
    const maxAttempts = Math.max(1, (this.cfg.retryAttempts ?? 2) + 1);
    let lastErr: unknown = null;
    let selfHeals = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) throw new ProviderError("aborted before request (user stop)", 0);
      assertWithinBudget(getUsage(), this.cfg.model, this.cfg.baseURL, this.cfg.budget);
      recordUsageDelta({ requests: 1 });

      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      this.linkAbort(signal, controller, onExternalAbort);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetch(this.messagesEndpoint(), {
          method: "POST",
          headers: this.headers(),
          body: bodyStr,
          signal: controller.signal,
        });

        // Self-heal: if Anthropic rejects `thinking` on an older/non-thinking Claude model, strip & retry once.
        if (resp.status === 400 && selfHeals < 2) {
          const txt = await resp.clone().text().catch(() => "");
          if (/"thinking"/.test(bodyStr) && /thinking/i.test(txt)) {
            try {
              const obj = JSON.parse(bodyStr) as Record<string, unknown>;
              delete obj.thinking;
              AnthropicProvider.thinkingBlockedModels.add(this.modelKey());
              bodyStr = JSON.stringify(obj);
              selfHeals++;
              attempt--;
              clearTimeout(timer);
              continue;
            } catch { /* ignore */ }
          }
        }

        if (RETRYABLE_STATUS.has(resp.status) && attempt < maxAttempts - 1) {
          const ra = Number(resp.headers.get("retry-after"));
          const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 20_000) : this.backoffDelay(attempt);
          recordUsageDelta({ retries: 1 });
          await this.sleepAbortable(wait, signal);
          continue;
        }
        return resp;
      } catch (e) {
        if (signal?.aborted || e instanceof BudgetExceededError) throw e;
        const msg = String((e as Error)?.message || e);
        const transient = /terminated|fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|network|aborted|timeout/i.test(msg);
        lastErr = e;
        if (!transient || attempt >= maxAttempts - 1) throw e;
        recordUsageDelta({ retries: 1 });
        await this.sleepAbortable(this.backoffDelay(attempt), signal);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
      }
    }
    throw lastErr instanceof Error ? lastErr : new ProviderError("Anthropic endpoint unreachable after retries");
  }

  private async check(resp: Response): Promise<void> {
    if (resp.ok) return;
    let detail = "";
    try {
      const text = await resp.text();
      try {
        const j = JSON.parse(text) as { error?: { message?: string; type?: string } };
        detail = j?.error?.message || text.slice(0, 500);
      } catch {
        detail = text.slice(0, 500);
      }
    } catch { /* ignore */ }
    throw new ProviderError(`Anthropic API error ${resp.status} ${resp.statusText}${detail ? `: ${detail}` : ""}`, resp.status);
  }

  private parseBlockingResponse(json: {
    content?: Array<{
      type?: string;
      text?: string;
      thinking?: string;
      signature?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
    stop_reason?: string | null;
    usage?: AnthropicUsage;
  }): ChatChoice {
    const promptTokens = this.noteUsage(json.usage);
    const textParts: string[] = [];
    const thinkParts: string[] = [];
    let thinkingSignature = "";
    const toolCalls: NativeToolCall[] = [];

    for (const b of json.content ?? []) {
      if (b.type === "text" && typeof b.text === "string") {
        textParts.push(b.text);
      } else if (b.type === "thinking") {
        if (typeof b.thinking === "string") thinkParts.push(b.thinking);
        if (typeof b.signature === "string" && b.signature) thinkingSignature = b.signature;
      } else if (b.type === "tool_use" && b.name) {
        toolCalls.push({
          id: b.id || `toolu_${toolCalls.length}`,
          name: b.name,
          args: (b.input && typeof b.input === "object" ? b.input : {}) as Record<string, unknown>,
        });
      }
    }

    const content = textParts.join("").trim();
    const reasoning = thinkParts.join("\n").trim();
    return {
      content,
      finishReason: mapStopReason(json.stop_reason),
      ...(reasoning ? { reasoning } : {}),
      ...(thinkingSignature ? { thinkingSignature } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      rawContent: content,
      ...(promptTokens ? { promptTokens } : {}),
    };
  }

  async chat(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatChoice> {
    const resp = await this.fetchWithRetry(this.body(messages, false), signal, this.cfg.requestTimeoutMs);
    await this.check(resp);
    const json = (await resp.json()) as Parameters<AnthropicProvider["parseBlockingResponse"]>[0];
    return this.parseBlockingResponse(json);
  }

  async chatTools(messages: ChatMessage[], tools: object[], signal?: AbortSignal): Promise<ChatChoice> {
    const timeout = Math.max(this.cfg.requestTimeoutMs, 600_000);
    const resp = await this.fetchWithRetry(this.body(messages, false, tools), signal, timeout);
    await this.check(resp);
    const json = (await resp.json()) as Parameters<AnthropicProvider["parseBlockingResponse"]>[0];
    return this.parseBlockingResponse(json);
  }

  private async runStream(
    messages: ChatMessage[],
    tools: object[] | undefined,
    onDelta: (delta: string) => void,
    onThinkingDelta: ((delta: string) => void) | undefined,
    signal: AbortSignal | undefined,
    timeoutMs: number,
    onToolCallDelta?: (slot: ToolCallStreamDelta) => void,
  ): Promise<ChatChoice> {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    this.linkAbort(signal, controller, onExternalAbort);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await this.fetchWithRetry(this.body(messages, true, tools), signal, timeoutMs);
      await this.check(resp);
      if (!resp.body) throw new ProviderError("Empty response body from Anthropic server");

      const readAll = async (): Promise<ChatChoice> => {
        const reader = resp.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let content = "";
        let reasoning = "";
        let thinkingSignature = "";
        let finishReason: string | null = null;
        const usageAcc: AnthropicUsage = {};
        const toolSlots = new Map<number, { id: string; name: string; jsonStr: string }>();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const raw of lines) {
            const line = raw.trim();
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            try {
              const ev = JSON.parse(payload) as {
                type?: string;
                index?: number;
                message?: { usage?: AnthropicUsage };
                content_block?: { type?: string; id?: string; name?: string; text?: string; thinking?: string; signature?: string };
                delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string; stop_reason?: string };
                usage?: AnthropicUsage;
              };

              if (ev.type === "message_start" && ev.message?.usage) {
                const u = ev.message.usage;
                if (typeof u.input_tokens === "number") usageAcc.input_tokens = u.input_tokens;
                if (typeof u.cache_creation_input_tokens === "number") usageAcc.cache_creation_input_tokens = u.cache_creation_input_tokens;
                if (typeof u.cache_read_input_tokens === "number") usageAcc.cache_read_input_tokens = u.cache_read_input_tokens;
                if (typeof u.output_tokens === "number") usageAcc.output_tokens = u.output_tokens;
              } else if (ev.type === "content_block_start" && ev.content_block && typeof ev.index === "number") {
                const cb = ev.content_block;
                if (cb.type === "tool_use") {
                  toolSlots.set(ev.index, { id: cb.id || `toolu_${ev.index}`, name: cb.name || "", jsonStr: "" });
                } else if (cb.type === "text" && cb.text) {
                  content += cb.text;
                  onDelta(cb.text);
                } else if (cb.type === "thinking") {
                  if (cb.thinking) {
                    reasoning += cb.thinking;
                    onThinkingDelta?.(cb.thinking);
                  }
                  if (cb.signature) thinkingSignature += cb.signature;
                }
              } else if (ev.type === "content_block_delta" && ev.delta) {
                const d = ev.delta;
                if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
                  content += d.text;
                  onDelta(d.text);
                } else if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
                  reasoning += d.thinking;
                  onThinkingDelta?.(d.thinking);
                } else if (d.type === "signature_delta" && typeof d.signature === "string") {
                  thinkingSignature += d.signature;
                } else if (d.type === "input_json_delta" && typeof ev.index === "number" && typeof d.partial_json === "string") {
                  const slot = toolSlots.get(ev.index);
                  if (slot) {
                    slot.jsonStr += d.partial_json;
                    if (onToolCallDelta && (slot.name === "write" || slot.name === "edit")) {
                      onToolCallDelta({ index: ev.index, id: slot.id, name: slot.name, argsStr: slot.jsonStr });
                    }
                  }
                }
              } else if (ev.type === "message_delta") {
                if (ev.delta?.stop_reason) finishReason = mapStopReason(ev.delta.stop_reason);
                if (ev.usage && typeof ev.usage.output_tokens === "number") {
                  usageAcc.output_tokens = ev.usage.output_tokens;
                }
              }
            } catch { /* ignore non-JSON SSE lines */ }
          }
        }

        const promptTokens = this.noteUsage(usageAcc);
        const toolCalls: NativeToolCall[] = [...toolSlots.values()]
          .filter((s) => s.name)
          .map((s) => {
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(s.jsonStr || "{}") as Record<string, unknown>;
            } catch {
              args = { __truncated: true };
            }
            return { id: s.id, name: s.name, args };
          });

        return {
          content: content.trim(),
          finishReason,
          ...(reasoning ? { reasoning } : {}),
          ...(thinkingSignature ? { thinkingSignature } : {}),
          ...(toolCalls.length ? { toolCalls } : {}),
          rawContent: content,
          ...(promptTokens ? { promptTokens } : {}),
        };
      };

      const abortP = new Promise<never>((_, rej) => {
        const bail = () =>
          rej(
            signal?.aborted
              ? new ProviderError("aborted (user stop)", 499)
              : new ProviderError(`Anthropic stream timed out after ${Math.round(timeoutMs / 1000)}s`),
          );
        if (controller.signal.aborted) bail();
        else controller.signal.addEventListener("abort", bail, { once: true });
      });

      try {
        return await Promise.race([readAll(), abortP]);
      } catch (e) {
        try { await resp.body.cancel(); } catch { /* ignore */ }
        throw e;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  async chatStream(
    messages: ChatMessage[],
    onToken: (delta: string) => void,
    signal?: AbortSignal,
    onThinkingDelta?: (delta: string) => void,
  ): Promise<ChatChoice> {
    return this.runStream(messages, undefined, onToken, onThinkingDelta, signal, this.cfg.requestTimeoutMs);
  }

  async chatToolsStream(
    messages: ChatMessage[],
    tools: object[],
    onDelta: (delta: string) => void,
    onThinkingDelta: (delta: string) => void,
    signal?: AbortSignal,
    onToolCallDelta?: (slot: ToolCallStreamDelta) => void,
  ): Promise<ChatChoice> {
    const timeout = Math.max(this.cfg.requestTimeoutMs, 600_000);
    return this.runStream(messages, tools, onDelta, onThinkingDelta, signal, timeout, onToolCallDelta);
  }

  async chatAuto(
    messages: ChatMessage[],
    onToken: (delta: string) => void,
    signal?: AbortSignal,
    onThinkingDelta?: (delta: string) => void,
  ): Promise<ChatChoice> {
    try {
      return await this.chatStream(messages, onToken, signal, onThinkingDelta);
    } catch (e) {
      if (e instanceof BudgetExceededError) throw e;
      if (e instanceof ProviderError && (String(e.message).includes("timed out") || e.status === 499 || (e.status ?? 0) >= 400)) {
        throw e;
      }
      const choice = await this.chat(messages, signal);
      if (choice.reasoning) onThinkingDelta?.(choice.reasoning);
      if (choice.content) onToken(choice.content);
      return choice;
    }
  }

  async listModels(): Promise<string[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetch(this.modelsEndpoint(), {
        headers: this.headers(),
        signal: controller.signal,
      });
      if (!resp.ok) throw new ProviderError(`HTTP ${resp.status}`, resp.status);
      const json = (await resp.json()) as { data?: Array<{ id?: string }> };
      return (json.data ?? []).map((m) => String(m.id || "").trim()).filter(Boolean);
    } finally {
      clearTimeout(timer);
    }
  }
}
