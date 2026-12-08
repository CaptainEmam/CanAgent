/* Native Google Gemini API Adapter (`v1beta/models/{model}:streamGenerateContent?alt=sse`) — Phase 3.
 * Replaces OpenAI-compatibility limitations when talking directly to generativelanguage.googleapis.com:
 *  - Native `thinkingConfig` (`thinkingBudget` for Gemini 2.5, `thinkingLevel` for Gemini 3)
 *    with `includeThoughts: true` → real token savings (true OFF / bounded thinking budgets).
 *  - Native `functionCall` / `functionResponse` + lossless `thoughtSignature` preservation
 *    across multi-round Gemini 3 tool loops (eliminates missing-thought_signature 400s).
 *  - Native `usageMetadata` telemetry (`cachedContentTokenCount`, `thoughtsTokenCount`,
 *    `promptTokenCount`) feeding SpendGuard with real cache-discounted cost accounting.
 *  - Clean `x-goog-api-key` header auth (key never placed in URL query strings) and
 *    filtered `/v1beta/models` catalog (generateContent chat models only, `models/` stripped). */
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

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  totalTokenCount?: number;
}

interface GeminiCandidate {
  content?: { parts?: GeminiPart[]; role?: string };
  finishReason?: string;
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
  usageMetadata?: GeminiUsageMetadata;
}

export function isGemini3Model(model: string): boolean {
  return /(?:^|\/)gemini[-_.]?[3-9]/i.test(model.trim());
}

export function isGemini25Model(model: string): boolean {
  return /(?:^|\/)gemini[-_.]?2\.5/i.test(model.trim());
}

/** Recursively sanitize JSON Schema into Gemini's supported OpenAPI Schema subset
 *  (removes `$schema`, `additionalProperties`, `exclusiveMinimum`, etc., and fills
 *  empty `items: {}` with `{ type: "string" }`). */
export function sanitizeGeminiSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "object", properties: {} };
  }
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const UNSUPPORTED = new Set([
    "$schema",
    "$id",
    "$defs",
    "definitions",
    "additionalProperties",
    "default",
    "examples",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "const",
    "title",
  ]);
  for (const [k, v] of Object.entries(src)) {
    if (UNSUPPORTED.has(k) || v === undefined) continue;
    if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = sanitizeGeminiSchema(pv);
      }
      out.properties = props;
    } else if (k === "items") {
      if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length > 0) {
        out.items = sanitizeGeminiSchema(v);
      } else {
        out.items = { type: "string" };
      }
    } else if ((k === "anyOf" || k === "oneOf") && Array.isArray(v)) {
      out[k] = v.map((item) => sanitizeGeminiSchema(item));
    } else {
      out[k] = v;
    }
  }
  if (!out.type && out.properties) out.type = "object";
  return out;
}

function parseDataUrlInline(url: string): GeminiPart | null {
  const m = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url.trim());
  if (!m) return null;
  return { inlineData: { mimeType: m[1].toLowerCase(), data: m[2].trim() } };
}

function mapGeminiFinishReason(reason: string | undefined, hasToolCalls: boolean): string | null {
  if (hasToolCalls) return "tool_calls";
  if (!reason) return null;
  if (reason === "MAX_TOKENS") return "length";
  if (reason === "STOP") return "stop";
  return reason.toLowerCase();
}

export class GeminiProvider implements LLMProvider {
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

  /** Normalize either `.../v1beta/openai` or `.../v1beta` to native `.../v1beta`. */
  private apiRoot(): string {
    const clean = (this.cfg.baseURL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const stripped = clean.replace(/\/openai$/i, "");
    return /\/v\d+(?:beta|alpha)?$/i.test(stripped) ? stripped : `${stripped}/v1beta`;
  }

  private cleanModel(): string {
    return (this.cfg.model || "gemini-2.5-pro").trim().replace(/^models\//i, "");
  }

  private modelKey(): string {
    return `${this.apiRoot().toLowerCase()}::${this.cleanModel().toLowerCase()}`;
  }

  private generateEndpoint(stream: boolean): string {
    const m = encodeURIComponent(this.cleanModel());
    return stream
      ? `${this.apiRoot()}/models/${m}:streamGenerateContent?alt=sse`
      : `${this.apiRoot()}/models/${m}:generateContent`;
  }

  private modelsEndpoint(): string {
    return `${this.apiRoot()}/models?pageSize=200`;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.cfg.apiKey) h["x-goog-api-key"] = this.cfg.apiKey;
    return h;
  }

  private convertTools(tools?: object[]): Array<{ functionDeclarations: Array<Record<string, unknown>> }> | undefined {
    if (!tools || !tools.length) return undefined;
    const decls: Array<Record<string, unknown>> = [];
    for (const raw of tools) {
      const t = raw as {
        function?: { name?: string; description?: string; parameters?: Record<string, unknown> };
        name?: string;
        description?: string;
        parameters?: Record<string, unknown>;
      };
      const fn = t.function ?? t;
      if (!fn.name) continue;
      const params = sanitizeGeminiSchema(fn.parameters ?? { type: "object", properties: {} });
      decls.push({
        name: fn.name,
        ...(fn.description ? { description: fn.description } : {}),
        parameters: params,
      });
    }
    return decls.length ? [{ functionDeclarations: decls }] : undefined;
  }

  /** Build native Gemini `generateContent` JSON body with `systemInstruction`,
   *  `functionDeclarations`, `thoughtSignature` replay, and `thinkingConfig`. */
  body(messages: ChatMessage[], tools?: object[]): string {
    const systemParts: string[] = [];
    const nonSystem: ChatMessage[] = [];
    const callIdToName = new Map<string, string>();

    for (const m of messages) {
      if (m.role === "system") {
        if (m.content && m.content.trim()) systemParts.push(m.content);
      } else {
        nonSystem.push(m);
        if (m.role === "assistant" && m.toolCalls?.length) {
          for (const tc of m.toolCalls) {
            if (tc.id && tc.name) callIdToName.set(tc.id, tc.name);
          }
        }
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

    const contents: GeminiContent[] = [];
    const pushMerged = (role: "user" | "model", parts: GeminiPart[]) => {
      if (!parts.length) return;
      const prev = contents[contents.length - 1];
      if (prev && prev.role === role) {
        prev.parts.push(...parts);
      } else {
        contents.push({ role, parts: [...parts] });
      }
    };

    for (let i = 0; i < nonSystem.length; i++) {
      const m = nonSystem[i];
      if (m.role === "user") {
        const parts: GeminiPart[] = [];
        if (m.content && m.content.trim()) parts.push({ text: m.content });
        if (i === lastImaged && m.images?.length) {
          for (const img of m.images) {
            const p = parseDataUrlInline(img);
            if (p) parts.push(p);
          }
        }
        if (!parts.length) parts.push({ text: " " });
        pushMerged("user", parts);
      } else if (m.role === "tool") {
        const fnName = (m.tool_call_id && callIdToName.get(m.tool_call_id)) || "tool";
        pushMerged("user", [
          {
            functionResponse: {
              name: fnName,
              response: { output: m.content || "(empty)" },
            },
          },
        ]);
      } else if (m.role === "assistant") {
        const parts: GeminiPart[] = [];
        if (m.content && m.content.trim()) {
          parts.push({ text: m.content });
        }
        if (m.toolCalls?.length) {
          for (const tc of m.toolCalls) {
            const extraGoogle = tc.extraContent?.google as { thought_signature?: string } | undefined;
            const thoughtSig =
              (typeof extraGoogle?.thought_signature === "string" && extraGoogle.thought_signature) ||
              (typeof tc.extraContent?.thoughtSignature === "string" && tc.extraContent.thoughtSignature) ||
              undefined;
            parts.push({
              functionCall: { name: tc.name, args: tc.args ?? {} },
              ...(thoughtSig ? { thoughtSignature: thoughtSig } : {}),
            });
          }
        }
        if (!parts.length) parts.push({ text: " " });
        pushMerged("model", parts);
      }
    }

    if (!contents.length || contents[0].role !== "user") {
      contents.unshift({ role: "user", parts: [{ text: "Continue." }] });
    }

    const model = this.cleanModel();
    const reasoningLevel = this.cfg.reasoning?.level ?? this.cfg.reasoningEffort ?? "medium";
    const suppressOnce = this.suppressThinkingOnce;
    this.suppressThinkingOnce = false;
    const tempOnce = this.temperatureOnce;
    this.temperatureOnce = null;

    const generationConfig: Record<string, unknown> = {};
    const maxOutputTokens = tools
      ? (this.cfg.maxTokens ?? this.cfg.nativeMaxTokens ?? 8192)
      : (this.cfg.maxTokens ?? null);
    if (maxOutputTokens !== null) generationConfig.maxOutputTokens = maxOutputTokens;

    if (tempOnce !== null) {
      generationConfig.temperature = tempOnce;
    } else if (this.cfg.samplingMode !== "server") {
      if (typeof this.cfg.temperature === "number") generationConfig.temperature = this.cfg.temperature;
      else if (this.cfg.samplingMode !== "manual") generationConfig.temperature = 0.2;
      if (typeof this.cfg.topP === "number") generationConfig.topP = this.cfg.topP;
      if (typeof this.cfg.topK === "number") generationConfig.topK = this.cfg.topK;
    }

    // Native thinkingConfig: exact budget / level control for token savings
    if (!GeminiProvider.thinkingBlockedModels.has(this.modelKey())) {
      if (isGemini3Model(model)) {
        if (suppressOnce || reasoningLevel === "off") {
          generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
        } else {
          const level = reasoningLevel === "high" ? "HIGH" : reasoningLevel === "low" ? "LOW" : "MEDIUM";
          generationConfig.thinkingConfig = { thinkingLevel: level, includeThoughts: true };
        }
      } else if (isGemini25Model(model)) {
        if (suppressOnce || reasoningLevel === "off") {
          generationConfig.thinkingConfig = { thinkingBudget: 0 };
        } else {
          const budget = reasoningLevel === "high" ? 16384 : reasoningLevel === "low" ? 2048 : 8192;
          generationConfig.thinkingConfig = { thinkingBudget: budget, includeThoughts: true };
        }
      }
    }

    const payload: Record<string, unknown> = {
      contents,
      ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
    };

    if (systemParts.length > 0) {
      payload.systemInstruction = { parts: [{ text: systemParts.join("\n\n") }] };
    }

    const geminiTools = this.convertTools(tools);
    if (geminiTools) {
      payload.tools = geminiTools;
      payload.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
    }

    return JSON.stringify(payload);
  }

  private noteUsage(u: GeminiUsageMetadata | undefined): number | undefined {
    if (!u) return undefined;
    const promptIn = Number(u.promptTokenCount) || 0;
    const cachedIn = Number(u.cachedContentTokenCount) || 0;
    const out = (Number(u.candidatesTokenCount) || 0) + (Number(u.thoughtsTokenCount) || 0);
    recordUsageDelta({ tokensIn: promptIn, tokensOut: out, cachedTokensIn: cachedIn });
    return promptIn > 0 ? promptIn : undefined;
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
    url: string,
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
        const resp = await fetch(url, {
          method: "POST",
          headers: this.headers(),
          body: bodyStr,
          signal: controller.signal,
        });

        // Self-heal: if a specific Gemini model rejects `thinkingConfig` / `thinkingBudget` / `thinkingLevel`
        if (resp.status === 400 && selfHeals < 2) {
          const txt = await resp.clone().text().catch(() => "");
          if (/"thinkingConfig"/.test(bodyStr) && /thinking(?:Config|Budget|Level)|Budget 0 is invalid/i.test(txt)) {
            try {
              const obj = JSON.parse(bodyStr) as { generationConfig?: Record<string, unknown> };
              if (obj.generationConfig?.thinkingConfig) {
                delete obj.generationConfig.thinkingConfig;
                GeminiProvider.thinkingBlockedModels.add(this.modelKey());
                bodyStr = JSON.stringify(obj);
                selfHeals++;
                attempt--;
                clearTimeout(timer);
                continue;
              }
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
    throw lastErr instanceof Error ? lastErr : new ProviderError("Gemini endpoint unreachable after retries");
  }

  private async check(resp: Response): Promise<void> {
    if (resp.ok) return;
    let detail = "";
    try {
      const text = await resp.text();
      try {
        const j = JSON.parse(text) as { error?: { message?: string } };
        detail = j?.error?.message || text.slice(0, 500);
      } catch {
        detail = text.slice(0, 500);
      }
    } catch { /* ignore */ }
    throw new ProviderError(`Gemini API error ${resp.status} ${resp.statusText}${detail ? `: ${detail}` : ""}`, resp.status);
  }

  private parseBlockingResponse(json: GeminiResponse): ChatChoice {
    const promptTokens = this.noteUsage(json.usageMetadata);
    const cand = json.candidates?.[0];
    const textParts: string[] = [];
    const thinkParts: string[] = [];
    const toolCalls: NativeToolCall[] = [];

    for (const p of cand?.content?.parts ?? []) {
      if (p.thought && typeof p.text === "string") {
        thinkParts.push(p.text);
      } else if (typeof p.text === "string" && p.text) {
        textParts.push(p.text);
      } else if (p.functionCall?.name) {
        toolCalls.push({
          id: `gfc_${toolCalls.length}`,
          name: p.functionCall.name,
          args: (p.functionCall.args && typeof p.functionCall.args === "object" ? p.functionCall.args : {}) as Record<string, unknown>,
          ...(p.thoughtSignature ? { extraContent: { google: { thought_signature: p.thoughtSignature } } } : {}),
        });
      }
    }

    const content = textParts.join("").trim();
    const reasoning = thinkParts.join("\n").trim();
    return {
      content,
      finishReason: mapGeminiFinishReason(cand?.finishReason, toolCalls.length > 0),
      ...(reasoning ? { reasoning } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      rawContent: content,
      ...(promptTokens ? { promptTokens } : {}),
    };
  }

  async chat(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatChoice> {
    const resp = await this.fetchWithRetry(
      this.generateEndpoint(false),
      this.body(messages),
      signal,
      this.cfg.requestTimeoutMs,
    );
    await this.check(resp);
    const json = (await resp.json()) as GeminiResponse;
    return this.parseBlockingResponse(json);
  }

  async chatTools(messages: ChatMessage[], tools: object[], signal?: AbortSignal): Promise<ChatChoice> {
    const timeout = Math.max(this.cfg.requestTimeoutMs, 600_000);
    const resp = await this.fetchWithRetry(this.generateEndpoint(false), this.body(messages, tools), signal, timeout);
    await this.check(resp);
    const json = (await resp.json()) as GeminiResponse;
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
      const resp = await this.fetchWithRetry(this.generateEndpoint(true), this.body(messages, tools), signal, timeoutMs);
      await this.check(resp);
      if (!resp.body) throw new ProviderError("Empty response body from Gemini server");

      const readAll = async (): Promise<ChatChoice> => {
        const reader = resp.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let content = "";
        let reasoning = "";
        let rawFinishReason: string | undefined;
        let lastUsage: GeminiUsageMetadata | undefined;
        const toolCalls: NativeToolCall[] = [];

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
              const ev = JSON.parse(payload) as GeminiResponse;
              if (ev.usageMetadata) lastUsage = ev.usageMetadata;
              const cand = ev.candidates?.[0];
              if (cand?.finishReason) rawFinishReason = cand.finishReason;
              for (const p of cand?.content?.parts ?? []) {
                if (p.thought && typeof p.text === "string" && p.text) {
                  reasoning += p.text;
                  onThinkingDelta?.(p.text);
                } else if (typeof p.text === "string" && p.text) {
                  content += p.text;
                  onDelta(p.text);
                } else if (p.functionCall?.name) {
                  const fcIdx = toolCalls.length;
                  const fcId = `gfc_${fcIdx}`;
                  const fcArgs = (p.functionCall.args && typeof p.functionCall.args === "object" ? p.functionCall.args : {}) as Record<string, unknown>;
                  toolCalls.push({
                    id: fcId,
                    name: p.functionCall.name,
                    args: fcArgs,
                    ...(p.thoughtSignature ? { extraContent: { google: { thought_signature: p.thoughtSignature } } } : {}),
                  });
                  if (onToolCallDelta && (p.functionCall.name === "write" || p.functionCall.name === "edit")) {
                    try {
                      onToolCallDelta({ index: fcIdx, id: fcId, name: p.functionCall.name, argsStr: JSON.stringify(fcArgs) });
                    } catch { /* best-effort */ }
                  }
                }
              }
            } catch { /* ignore non-JSON SSE keep-alive */ }
          }
        }

        const promptTokens = this.noteUsage(lastUsage);
        return {
          content: content.trim(),
          finishReason: mapGeminiFinishReason(rawFinishReason, toolCalls.length > 0),
          ...(reasoning ? { reasoning } : {}),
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
              : new ProviderError(`Gemini stream timed out after ${Math.round(timeoutMs / 1000)}s`),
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
      const json = (await resp.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      return (json.models ?? [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => String(m.name || "").replace(/^models\//i, "").trim())
        .filter((id) => id && !/(?:embedding|imagen|veo|aqa|tts|whisper)/i.test(id));
    } finally {
      clearTimeout(timer);
    }
  }
}
