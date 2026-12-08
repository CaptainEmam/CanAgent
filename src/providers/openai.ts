import type { ToolCallStreamDelta } from "../agent/tool-stream-diff";
import type { Config } from "../config";
import { decodeHarmonyText } from "../harmony";
import { decodeGemmaText, isGemmaModel, parseGemmaArgsObject } from "../gemma";
import { assertWithinBudget, BudgetExceededError } from "./spend-guard";
import {
  resolveProviderProfile,
  isOpenAIReasoningModel,
  isReasoningModelId,
  normalizeMistralToolId,
} from "./provider-profiles";
import type { LLMProvider } from "./types";
export { BudgetExceededError };

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** tool role: the tool_call this message answers (OpenAI continuation) */
  tool_call_id?: string;
  /** assistant role: native tool calls issued with this message (harmony models) */
  toolCalls?: NativeToolCall[];
  /** assistant role: captured reasoning/thinking text (re-sent as `reasoning_content`
   *  for providers like DeepSeek Reasoner / Moonshot Kimi that require it on tool rounds). */
  thinking?: string;
  /** assistant role: cryptographic signature accompanying an Anthropic Extended
   *  Thinking block (required by Anthropic when replaying thinking across tool rounds). */
  thinkingSignature?: string;
  /** VISION (user role): data-URL images attached to this message. The wire
   *  builder sends images ONLY on the LAST message carrying them — older
   *  rounds degrade to their text so history resends never re-upload MBs. */
  images?: string[];
}

/** A tool call returned in the OpenAI-native `message.tool_calls` form
 *  (harmony models such as gpt-oss via KoboldCpp). */
export interface NativeToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Provider-specific opaque metadata attached to a tool call (e.g. Gemini 3
   *  `extra_content.google.thought_signature`), preserved verbatim across rounds. */
  extraContent?: Record<string, unknown>;
}

/** REASONING CONTROLLER — prompt soft-switch table: models that can disable
 *  thinking via a token appended to the message. GENERAL mechanism: adding
 *  a future model = one table row (no code branches). */
export const SOFT_OFF_SWITCHES: Array<[RegExp, string]> = [
  [/qwen/i, "/no_think"],
];
export function softOffToken(model: string): string | null {
  for (const [re, token] of SOFT_OFF_SWITCHES) if (re.test(model)) return token;
  return null;
}

/** Hybrid-thinking model families whose Jinja chat templates on llama.cpp /
 *  vLLM / SGLang / OpenAI-compatible servers honor
 *  `chat_template_kwargs: { enable_thinking: false }` when reasoning=off or
 *  during one-shot thinking suppression. */
export const TEMPLATE_THINKING_MODEL_RE =
  /(qwen|qwq|glm[-_.]?(?:4\.[5-9]|[5-9]|z1)|deepseek[-_.]?(?:r\d|v3\.[12]|reason)|kimi[-_.]?k\d|minimax[-_.]?m[12]|nemotron|seed[-_.]?thinking|thinking)/i;

export interface ChatChoice {
  /** Full assistant text (reasoning-free). */
  content: string;
  finishReason: string | null;
  /** Harmony reasoning channel (`delta.reasoning_content` / `delta.reasoning`).
   *  LIVE-PROBED on KoboldCpp gpt-oss: the model's analysis AND its trained
   *  tool-call syntax land HERE while `content` stays empty — the agent scans
   *  it for tool calls but never displays or stores it. */
  reasoning?: string;
  /** Cryptographic signature for Anthropic Extended Thinking blocks (replayed verbatim
   *  on multi-turn tool calls so Anthropic validates interleaved thinking). */
  thinkingSignature?: string;
  /** Native tool calls, when the model issued any. */
  toolCalls?: NativeToolCall[];
  /** chatTools only: UNFILTERED message content (with any harmony leak) —
   *  the agent re-parses this to recover tool calls the server failed to
   *  convert (commentary text-call dumps). */
  rawContent?: string;
  /** ROADMAP 0.4/0.5: the server's REAL prompt-token count for THIS request
   *  (from the usage chunk) — the agent uses it to calibrate its estimator. */
  promptTokens?: number;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

/* ── USAGE ACCOUNTING (ROADMAP 0.3): session-wide token/request telemetry.
 *  Cumulative per process; the server snapshots deltas per turn and resets
 *  on /api/new. Streams cannot report usage reliably on Kobold (the usage
 *  chunk needs stream_options.include_usage, unsupported there) — streaming
 *  rounds count requests/retries only. ── */
export interface UsageStats {
  requests: number;
  retries: number;
  tokensIn: number;
  tokensOut: number;
  /** Cached prompt tokens reported by providers supporting prompt caching
   *  (OpenAI `prompt_tokens_details.cached_tokens`, DeepSeek `prompt_cache_hit_tokens`,
   *  Anthropic `cache_read_input_tokens`, Gemini `cachedContentTokenCount`). */
  cachedTokensIn?: number;
}
let USAGE: UsageStats = { requests: 0, retries: 0, tokensIn: 0, tokensOut: 0, cachedTokensIn: 0 };
export function getUsage(): UsageStats {
  return { ...USAGE };
}
export function resetUsage(): void {
  USAGE = { requests: 0, retries: 0, tokensIn: 0, tokensOut: 0, cachedTokensIn: 0 };
}
export function recordUsageDelta(delta: {
  requests?: number;
  retries?: number;
  tokensIn?: number;
  tokensOut?: number;
  cachedTokensIn?: number;
}): void {
  if (delta.requests) USAGE.requests += delta.requests;
  if (delta.retries) USAGE.retries += delta.retries;
  if (delta.tokensIn) USAGE.tokensIn += delta.tokensIn;
  if (delta.tokensOut) USAGE.tokensOut += delta.tokensOut;
  if (delta.cachedTokensIn) USAGE.cachedTokensIn = (USAGE.cachedTokensIn || 0) + delta.cachedTokensIn;
}

/**
 * OpenAI-compatible chat client (works with Ollama, LM Studio, vLLM,
 * OpenAI, OpenRouter, Groq, Together, DeepSeek, or any local proxy).
 */
/** Detect degenerate token/sentence repetition loops in a live reasoning stream
 *  (live RCA on gpt-oss-20b: repeated "Also we used get_session in tasks router
 *  but not imported." 45× in reasoning_content until burning all 4096 tokens, or
 *  emitted thousands of `..??..??..` garbage tokens). Breaking the stream early
 *  saves 60–90s per stuck round and lets the agent rotate immediately. */
/** Unicode variation selectors, zero-width/format chars, and combining marks
 *  never legitimately repeat 20+ times consecutively (catches quantized model
 *  emoji/Arabic `\uFE0F` degeneration loops). */
const INVISIBLE_STUTTER_RE = /([\uFE00-\uFE0F\u200B-\u200F\u0300-\u036F])\1{19,}/;
const STUTTER_TRIM_RE = /(?:([.?…!_=\-*#~]{1,6})\1{10,}|([\uFE00-\uFE0F\u200B-\u200F\u0300-\u036F])\2{9,})[\s\S]*$/;

export function hasStreamRepetitionLoop(text: string): boolean {
  if (text.length >= 40 && INVISIBLE_STUTTER_RE.test(text.slice(-300))) return true;
  if (text.length < 160) return false;
  const shortTail = text.slice(-650);
  // 1. Degenerate punctuation/symbol stutter (e.g. `..??..??..` × 25+)
  if (/([.?…!_=\-*#~]{1,6})\1{24,}/.test(shortTail)) return true;
  // 2. Consecutive short/medium phrase repetition (20–140 chars repeated ≥4× in a row)
  if (shortTail.length >= 120 && /(\S[\s\S]{19,140}?)\1{3,}/.test(shortTail)) return true;
  // 3. Long-block / paragraph repetition (O(N), zero regex backtracking):
  //    live RCA (2026-11-23 GLM-4.7-Flash) showed 300-400 char paragraphs looping
  //    12+ times until burning all 6,144 tokens (~4 min/round) because the 140-char
  //    span cap and 650-char tail could never see them.
  if (text.length >= 300) {
    const tail = text.slice(-3200);
    // 3a. Identical paragraph/line (≥50 chars) occurring ≥3× in the last 3.2k chars
    const paras = tail
      .split(/\r?\n+/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .filter((p) => p.length >= 50);
    if (paras.length >= 3) {
      const counts = new Map<string, number>();
      for (const p of paras) {
        const n = (counts.get(p) ?? 0) + 1;
        if (n >= 3) return true;
        counts.set(p, n);
      }
    }
    // 3b. Identical sentence (≥40 chars) occurring ≥4× in the last 3.2k chars
    //     (catches alternating A→B→A→B→A→B cycles across paragraphs)
    const sentences = tail
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?؟])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 40);
    if (sentences.length >= 4) {
      const sCounts = new Map<string, number>();
      for (const s of sentences) {
        const n = (sCounts.get(s) ?? 0) + 1;
        if (n >= 4) return true;
        sCounts.set(s, n);
      }
    }
  }
  return false;
}

/** DEEP AUDIT P1-11 — CONTENT-stream repetition (the E2E live failure: the
 *  model looped "Let me just accept that these tests are contradictory and"
 *  ×3 in VISIBLE content until max-tokens cut it mid-sentence; the reasoning
 *  detector never looks at content). Content needs its OWN predicate: the
 *  generic 20-140-char span rule false-positives on legitimately repeated
 *  code lines, so here a loop is (a) the degenerate punctuation stutter, or
 *  (b) an identical LINE of ≥25 chars repeated ≥3× consecutively. */
export function hasContentRepetitionLoop(text: string): boolean {
  if (text.length >= 40 && INVISIBLE_STUTTER_RE.test(text.slice(-300))) return true;
  if (text.length < 200) return false;
  const tail = text.slice(-900);
  if (/([.?…!_=\-*#~]{1,6})\1{24,}/.test(tail)) return true;
  const lines = tail.split("\n").filter((l) => l.trim().length >= 25);
  if (lines.length >= 3) {
    const last = lines[lines.length - 1].trim();
    let run = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].trim() === last) run++;
      else break;
    }
    if (run >= 3) return true;
  }
  return false;
}

/** While a <mtool> block is still OPEN, cutting the stream would orphan a
 *  half-written tool call — never break on repetition in that state. */
function hasOpenToolBlock(text: string): boolean {
  const open = text.lastIndexOf("<mtool>");
  if (open === -1) return false;
  return text.lastIndexOf("</mtool>") < open;
}

/** Trim the repeated tail off a reasoning string after a loop break. */
function trimReasoningLoopTail(text: string): string {
  const cleaned = text
    .replace(/([.?…!_=\-*#~]{1,6})\1{10,}[\s\S]*$/, "$1")
    .replace(/([\uFE00-\uFE0F\u200B-\u200F\u0300-\u036F])\1{9,}[\s\S]*$/, "")
    .replace(/(\S[\s\S]{19,140}?)\1{2,}[\s\S]*$/, "$1");
  // Also deduplicate repeated paragraphs (≥50 chars) left from long-block loop breaks
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const para of cleaned.split(/\r?\n\r?\n/)) {
    const norm = para.replace(/\s+/g, " ").trim();
    if (norm.length >= 50) {
      if (seen.has(norm)) continue;
      seen.add(norm);
    }
    kept.push(para);
  }
  return kept.join("\n\n").trim();
}

/* ── TRAILING-ASSISTANT SHIELD (production RCA, 2026-11-14) ──────────────
 * A Retry/steer landing mid-generation can leave the history tail with 2+
 * consecutive assistant messages; KoboldCpp's OpenAI-compatible API rejects
 * that with 400 "Cannot have 2 or more assistant messages at the end of the
 * list" — killing the round before any retry could help. Applied at the
 * single wire choke point (body()) so EVERY send path (blocking, native
 * tools, streaming, rescue, ledger) is covered by one fix.
 *
 * الفصل: رسالة user فاصلة قبل كل assistant إضافي في الذيل — محتواها يبدأ
 * بـ "[" (اصطلاح الـ harness: لا يُعد رسالة مستخدم حقيقية في أي فلتر —
 * lastRealUserText وobjectiveGuard وgoal-anchor كلها تتخطاه). ── */
export const CONTINUATION_SEPARATOR =
  "[system harness notice: continuation separator — NOT user text] The previous reply was interrupted mid-turn; continue from where it stopped.";

export function sanitizeTrailingAssistants(messages: ChatMessage[]): ChatMessage[] {
  if (messages.length < 2) return messages;
  // قياس الجريان الختامي من assistant (assistant مع toolCalls يتبعه role:"tool"
  // يعني الذيل "tool" — سليم، لا داعي للفصل).
  let run = 0;
  for (let i = messages.length - 1; i >= 0 && messages[i].role === "assistant"; i--) run++;
  if (run < 2) return messages;
  const out = [...messages];
  // حقن فاصل user قبل كل assistant من الثاني في الجريان — يكسر كل الأزواج
  // المتتالية في الذيل، وأزواج الـ assistant وسط القائمة مشروعة عند كل backends.
  // الحقن تنازلي (من الآخر للأول) عشان الإزاحات لا تُزيح المواضع المحسوبة.
  for (let k = messages.length - 1; k >= messages.length - run + 1; k--) {
    out.splice(k, 0, { role: "user", content: CONTINUATION_SEPARATOR });
  }
  return out;
}

export class OpenAIProvider implements LLMProvider {
  constructor(private cfg: Config) {}  /** ONE-SHOT THINKING SUPPRESS (armed by the agent after an empty
   *  `length`-cut round on the text protocol) — consumed by the NEXT body()
   *  build, which drops reasoning_effort and sends the qwen off-switch. */
  private suppressThinkingOnce = false;
  suppressThinkingForNextRequest(): void {
    this.suppressThinkingOnce = true;
  }

  /** ONE-SHOT TEMPERATURE OVERRIDE (collapse recovery attempt 2, item 3 /
   *  bench 0): the NEXT request samples at the given temperature, then the
   *  configured value returns. Attempt-2-only lever — never a user setting. */
  private temperatureOnce: number | null = null;
  setTemperatureForNextRequest(t: number): void {
    this.temperatureOnce = t;
  }

  /** ONE-SHOT REQUIRED TOOL CHOICE (Session 88 deep RCA P0-1): armed by the
   *  agent when a model drops its tool call mid-task ("Let me fix both
   *  templates." with 0 tool_calls) or repeats advisory prose — forces the
   *  NEXT request to send `tool_choice: "required"` (auto-healing back to
   *  `"auto"` per endpoint if any backend rejects it with HTTP 400). */
  private requireToolOnce = false;
  requireToolChoiceForNextRequest(): void {
    this.requireToolOnce = true;
  }

  /** final-audit 4 P3 (cross-turn leak): a one-shot flag armed on the LAST
   *  round of a turn is consumed only by the next body() build — but an
   *  abort/fatal on the next turn's first request returns BEFORE the provider
   *  call, so the stale lever rode into a turn it was never meant for. run()
   *  clears all one-shots at turn start. */
  resetOneShots(): void {
    this.suppressThinkingOnce = false;
    this.temperatureOnce = null;
    this.requireToolOnce = false;
  }

  /** BODY-READ DEADLINE (deep audit P2-1): the per-attempt transport timer is
   *  cleared the moment headers land — a server that stalls mid-body (local
   *  MoE offload hiccup, swap pressure) used to hang the blocking paths
   *  forever. Race the body read with a bounded deadline. */
  private withBodyDeadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const bail = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new ProviderError(`${what} timed out after ${Math.round(ms / 1000)}s (server stalled mid-body)`)), ms);
    });
    // If the deadline wins the race, the still-pending body read must not
    // strand a rejection — Node 22's default (--unhandled-rejections=throw)
    // would kill the process. The bail error is the one that surfaces.
    p.catch(() => {});
    return Promise.race([p, bail]).finally(() => clearTimeout(timer));
  }

  private cleanBaseURL(): string {
    return (this.cfg.baseURL || "").replace(/\/+$/, "");
  }

  private endpoint(): string {
    return `${this.cleanBaseURL()}/chat/completions`;
  }

  /** CLOUD vs LOCAL gate (2026-11-05 user request: generalize the sampler
   *  fix to every cloud provider WITHOUT touching local backends).
   *  LOCAL = localhost / 127.x / ::1 / *.local / LAN IPs (10., 192.168.,
   *  172.16-31.) / dot-less container hostnames (kobold, vllm…).
   *  Everything else is CLOUD → Kobold-only samplers are pre-emptively
   *  stripped in body() (NVIDIA verified live to reject them). */
  private isLocalEndpoint(): boolean {
    try {
      const h = new URL(this.cfg.baseURL).hostname.toLowerCase();
      if (h === "localhost" || h === "::1" || h.endsWith(".local")) return true;
      if (/^127\./.test(h)) return true;
      if (/^10\./.test(h)) return true;
      if (/^192\.168\./.test(h)) return true;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
      if (!h.includes(".")) return true; // container name on the docker net
      return false;
    } catch {
      return false; // unparseable URL → treat as cloud (reactive heal backs us)
    }
  }

  private headers(): Record<string, string> {
    const profile = resolveProviderProfile(this.cfg.baseURL);
    const h: Record<string, string> = {
      "Content-Type": "application/json",
      ...(profile?.extraHeaders ?? {}),
    };
    if (this.cfg.apiKey) h.Authorization = `Bearer ${this.cfg.apiKey}`;
    return h;
  }

  private body(messages: ChatMessage[], stream: boolean, tools?: object[]): string {
    const profile = resolveProviderProfile(this.cfg.baseURL);
    const local = this.isLocalEndpoint();
    // TRAILING-ASSISTANT SHIELD: applied at the single wire choke point (see
    // the function above) — every send path is covered by one fix.
    messages = sanitizeTrailingAssistants(messages);
    // VISION: images ride ONLY on the LAST message that carries them — the
    // model sees each attachment once; older rounds degrade to their text
    // so per-round history resends never re-upload megabytes of base64.
    let lastImaged = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].images?.length) { lastImaged = i; break; }
    }
    const strictMistralIds = !!profile?.strictToolCallIdLen9;
    // Harmony continuation fields (tool_call_id / toolCalls) serialize only
    // when present — plain gemma-style history is unaffected.
    const wire = messages.map((m, i) => {
      const out: Record<string, unknown> = { role: m.role, content: m.content };
      if (i === lastImaged && m.images?.length) {
        // OpenAI vision format — llama.cpp (mmproj), Ollama & LM Studio accept it
        out.content = [
          { type: "text", text: m.content },
          ...m.images.map((u) => ({ type: "image_url", image_url: { url: u } })),
        ];
      }
      if (m.tool_call_id) {
        out.tool_call_id = strictMistralIds ? normalizeMistralToolId(m.tool_call_id, i) : m.tool_call_id;
      }
      if (m.toolCalls?.length) {
        out.tool_calls = m.toolCalls.map((t, ti) => ({
          id: strictMistralIds ? normalizeMistralToolId(t.id, ti) : t.id,
          type: "function",
          function: { name: t.name, arguments: JSON.stringify(t.args ?? {}) },
          ...(t.extraContent ? { extra_content: t.extraContent } : {}),
        }));
        // DeepSeek Reasoner / Moonshot Kimi require `reasoning_content` echoed
        // on assistant messages that issued tool_calls within the same turn.
        if (profile?.resendReasoningContent && typeof m.thinking === "string" && m.thinking.trim()) {
          out.reasoning_content = m.thinking;
        }
      }
      return out;
    });
    const isGoogle = profile?.id === "google" || /googleapis\.com/i.test(this.cfg.baseURL);
    const isOpenAI = profile?.id === "openai" || /api\.openai\.com/i.test(this.cfg.baseURL);
    const isAnthropic = profile?.id === "anthropic" || /api\.anthropic\.com/i.test(this.cfg.baseURL);
    const isZhipuCloud = !!profile?.zhipuThinkingField || /(?:open\.bigmodel\.cn|api\.z\.ai)/i.test(this.cfg.baseURL);
    const isOaiReasonModel = isOpenAIReasoningModel(this.cfg.model);
    const isAnyReasonModel = isReasoningModelId(this.cfg.model);
    const harmony = /\b(gpt-oss|harmony)\b/i.test(this.cfg.model);
    const reasoningLevel = this.cfg.reasoning?.level ?? this.cfg.reasoningEffort ?? "medium";
    const effort = reasoningLevel === "off" ? "low" : reasoningLevel;
    const suppressOnce = this.suppressThinkingOnce;
    this.suppressThinkingOnce = false;

    // Decide whether `reasoning_effort` should ride on this request:
    // - LOCAL endpoints keep 100% existing behavior (reasoning-controller contract).
    // - CLOUD endpoints consult `profile.reasoningEffortMode` so plain non-thinking
    //   models (Groq Llama, Mistral, DeepSeek, Cerebras, etc.) don't hit 400s.
    let allowReasoningEffort = !suppressOnce && !this.isReasoningEffortBlocked() && (harmony || reasoningLevel !== "off");
    if (allowReasoningEffort && !local && profile?.reasoningEffortMode) {
      if (profile.reasoningEffortMode === "never") allowReasoningEffort = false;
      else if (profile.reasoningEffortMode === "reasoning-models-only" && !isAnyReasonModel) allowReasoningEffort = false;
    }

    // ONE-SHOT TEMPERATURE OVERRIDE (collapse recovery attempt 2): consumed
    // here, then the configured value returns for every later request.
    const tempOnce = this.temperatureOnce;
    this.temperatureOnce = null;
    const reqToolOnce = this.requireToolOnce;
    this.requireToolOnce = false;
    // OpenAI o1/o3/o4/gpt-5 and Anthropic (when reasoning_effort is active) reject non-1.0 temperature.
    const omitTemp =
      !local &&
      ((!!profile?.omitTemperatureForReasoning && isOaiReasonModel) ||
        (isAnthropic && allowReasoningEffort));
    const serverSampling = this.cfg.samplingMode === "server";
    const sampling: Record<string, unknown> = {};
    if (!omitTemp) {
      if (tempOnce !== null) {
        sampling.temperature = tempOnce;
      } else if (!serverSampling) {
        if (typeof this.cfg.temperature === "number") {
          sampling.temperature = this.cfg.temperature;
        } else if (this.cfg.samplingMode !== "manual") {
          sampling.temperature = 0.2;
        }
      }
    }

    if (!serverSampling) {
      if (typeof this.cfg.topP === "number" && !omitTemp) sampling.top_p = this.cfg.topP;
      if (!isGoogle && !profile?.omitPenalties) {
        if (typeof this.cfg.frequencyPenalty === "number") sampling.frequency_penalty = this.cfg.frequencyPenalty;
        if (typeof this.cfg.presencePenalty === "number") sampling.presence_penalty = this.cfg.presencePenalty;
      }
      if (!isGoogle && !isOpenAI && !profile?.omitCustomSamplers) {
        if (typeof this.cfg.topK === "number") sampling.top_k = this.cfg.topK;
        if (typeof this.cfg.minP === "number") sampling.min_p = this.cfg.minP;
        if (typeof this.cfg.repeatPenalty === "number" && local) sampling.rep_pen = this.cfg.repeatPenalty;
      }
    }
    // SAMPLER SELF-HEAL: keys rejected once on endpoints of the same kind are dropped.
    {
      const kind = local ? "local" : "cloud";
      for (const [k, origin] of OpenAIProvider.blockedSamplers) {
        if (origin === kind) delete sampling[k];
      }
    }

    // Resolve output token cap & field name (`max_tokens` vs `max_completion_tokens`).
    const rawCap = tools
      ? (this.cfg.maxTokens ?? this.cfg.nativeMaxTokens ?? 8192)
      : (this.cfg.maxTokens ?? (profile?.requireMaxTokensAlways ? 4096 : null));
    const learnedClamp = OpenAIProvider.maxTokenClampByEndpointModel.get(this.endpointModelKey());
    const effectiveCap =
      rawCap !== null && learnedClamp !== undefined ? Math.min(rawCap, learnedClamp) : rawCap;
    const useMaxCompTokens =
      (!local && !!profile?.useMaxCompletionTokensForReasoning && isOaiReasonModel) ||
      OpenAIProvider.maxCompletionTokensModels.has(this.endpointModelKey());
    const tokenCapField: Record<string, unknown> =
      effectiveCap !== null
        ? (useMaxCompTokens ? { max_completion_tokens: effectiveCap } : { max_tokens: effectiveCap })
        : {};

    const payload: Record<string, unknown> = {
      model: this.cfg.model,
      messages: wire,
      stream,
      ...sampling,
      ...(allowReasoningEffort ? { reasoning_effort: effort } : {}),
      // OFF-SWITCH: hybrid-thinking Jinja templates (Qwen3, GLM-4.5/4.7/5,
      // DeepSeek R1/V3.1+, Kimi K2, MiniMax, Nemotron…) honor
      // chat_template_kwargs on llama.cpp --jinja, vLLM, SGLang & compatible
      // proxies; strict clouds (OpenAI/Google/Anthropic/Zhipu) are skipped and any
      // server that rejects it once auto-heals per endpoint in fetchWithRetry.
      ...((reasoningLevel === "off" || suppressOnce) &&
        TEMPLATE_THINKING_MODEL_RE.test(this.cfg.model) &&
        !isOpenAI && !isGoogle && !isAnthropic && !isZhipuCloud && !profile?.omitCustomSamplers &&
        !this.isTemplateKwargsBlocked()
        ? { chat_template_kwargs: { enable_thinking: false } }
        : {}),
      // Zhipu official cloud API (open.bigmodel.cn / api.z.ai) uses `thinking: { type: "disabled" }`
      ...((reasoningLevel === "off" || suppressOnce) && isZhipuCloud
        ? { thinking: { type: "disabled" } }
        : {}),
      ...(stream && !this.isStreamUsageBlocked()
        ? { stream_options: { include_usage: true } }
        : {}),
      ...(tools
        ? {
            tools,
            tool_choice:
              reqToolOnce && !this.isToolChoiceRequiredBlocked() ? "required" : "auto",
          }
        : {}),
      ...tokenCapField,
    };
    return JSON.stringify(payload);
  }

  /** Strip harmony control tokens that leak into `content` (KoboldCpp gpt-oss).
   *  ROADMAP 1.7: driven by the unified harmony decoder (src/harmony.ts) —
   *  full-token canonical forms AND the markerless wet-glue forms resolve to
   *  structured channels; only the FINAL channel survives as the reply. An
   *  analysis/commentary-only dump is reasoning, never a reply → "". */
  static stripHarmony(s: string): string {
    const out = s ?? "";
    const d = decodeHarmonyText(out);
    const text = !d.hasHarmony ? out.replace(/<\|[^|>\n]{1,40}\|>/g, "").trim() : (d.finalText || "");
    return text.replace(/\[TASK STATE\][\s\S]*$/i, "").trim();
  }

  /** Marker-less harmony leak detection (post-decode form Kobold emits).
   *  ROADMAP 1.7: delegated to the decoder — channel junk with no final
   *  content is the drop-entirely case. */
  static looksLikeMarkerlessLeak(s: string): boolean {
    if (!s) return false;
    return decodeHarmonyText(s).hasLeak;
  }

  /** Strip Gemma control/thought/tool tokens that leak into `content`
   *  (driven by the dedicated Gemma decoder in src/gemma.ts). */
  static stripGemma(s: string): string {
    const out = s ?? "";
    const d = decodeGemmaText(out);
    const text = !d.hasGemma ? out.trim() : d.finalText;
    return text.replace(/\[TASK STATE\][\s\S]*$/i, "").trim();
  }

  private async check(resp: Response): Promise<void> {
    if (resp.ok) return;
    let detail = "";
    let htmlPage = false;
    let htmlTitle = "";
    try {
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      const text = await resp.text();
      // HTML ERROR PAGE CLASSIFICATION (live RCA 2026-11-12): a model round
      // POSTed into a python http.server that had dual-bind-hijacked the
      // endpoint's port — the old code pasted 500 chars of the HTML error
      // page into the chat. An HTML body here means a WEB server answered,
      // never the model backend: say so, actionably, with the title only.
      if (ct.includes("text/html") || /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(text)) {
        htmlPage = true;
        const tm = /<title>([^<]*)<\/title>/i.exec(text);
        if (tm) htmlTitle = tm[1].trim().slice(0, 80);
      } else {
        try {
          const j = JSON.parse(text);
          if (Array.isArray(j) && j[0]?.error?.message) {
            detail = j[0].error.message;
          } else if (j?.error?.message) {
            detail = j.error.message;
          } else {
            detail = text.slice(0, 500);
          }
        } catch {
          detail = text.slice(0, 500);
        }
      }
    } catch { /* ignore */ }
    if (htmlPage) {
      throw new ProviderError(
        `API error ${resp.status} ${resp.statusText} — the endpoint returned an HTML page, NOT JSON` +
          (htmlTitle ? ` (page title: "${htmlTitle}")` : "") +
          `. ${this.cfg.baseURL} is being answered by a web server, not the model backend. ` +
          `Another process likely took over the port (e.g. a "python -m http.server" started on the same port), ` +
          `or baseURL points at a website instead of an OpenAI-compatible API. ` +
          `Check what is listening on the baseURL port and restart the model server.`,
        resp.status,
      );
    }
    // 429 WITHOUT Retry-After + NVIDIA problem+json shape (live RCA
    // 2026-11-05: `{"status":429,"title":"Too Many Requests"}` on
    // ai-synthetic-video-detector) — NVIDIA returns this DETERMINISTICALLY
    // for models that cannot serve chat/completions on your account tier
    // (non-chat models, unentitled/deprecated functions return 404/410 the
    // same way). Retrying never helps — tell the user the actionable fix.
    let hint = "";
    if (
      resp.status === 429 && !resp.headers.get("retry-after") &&
      /"status"\s*:\s*429/.test(detail) && detail.length < 200
    ) {
      hint =
        " — this endpoint returned 429 with no Retry-After, which for NVIDIA NIM means the MODEL cannot serve chat requests on your account (non-chat model, or not entitled on your tier) — NOT a temporary rate limit. Pick a chat LLM from the model list instead; note many catalog entries may be unavailable on the free tier, so try another if one fails the same way.";
    }
    throw new ProviderError(
      `API error ${resp.status} ${resp.statusText}${detail ? `: ${detail}` : ""}${hint}`,
      resp.status,
    );
  }

  /** Abort-link helper: propagate an external signal to this request's
   *  controller. CRITICAL: an already-aborted signal fires NO "abort" event,
   *  so addEventListener alone silently misses stop requests that land
   *  between rounds/tools (live: the unified stop button kept the agent
   *  running — every new request proceeded as if uncancelled). Both halves:
   *  bail out NOW when already aborted + forward future aborts. */
  private linkAbort(signal: AbortSignal | undefined, controller: AbortController, onAbort: () => void): void {
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  }

  /* ── ROADMAP 0.3 — HARDENED TRANSPORT ────────────────────────────────
   *  ONE retry path for every wire mode: exponential backoff with full
   *  jitter, Retry-After honored (429), transient-network detection, user
   *  stop NEVER retried, per-attempt timeout, usage/retry accounting. ── */
  private static readonly RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
  /** flipped per-endpoint when a backend rejects stream_options (old Kobold) */
  private static streamUsageBlocked = false;
  private static streamUsageBlockedEndpoints = new Set<string>();
  /** REASONING CONTROLLER self-heal flag: a backend that rejected the
   *  standard reasoning_effort field once gets all future bodies stripped for that endpoint. */
  private static reasoningEffortBlocked = false;
  private static reasoningEffortBlockedEndpoints = new Set<string>();
  /** Self-heal flag for backends that reject `chat_template_kwargs` with 400. */
  private static templateKwargsBlockedEndpoints = new Set<string>();
  /** Self-heal flag for backends that reject `tool_choice: "required"` with 400. */
  private static toolChoiceRequiredBlockedEndpoints = new Set<string>();
  /** Self-heal set for endpoint+model pairs that require `max_completion_tokens`. */
  private static maxCompletionTokensModels = new Set<string>();
  /** Self-heal cap learned when a provider returns `max_tokens must be <= N`. */
  private static maxTokenClampByEndpointModel = new Map<string, number>();

  private endpointKey(): string {
    return (this.cfg.baseURL || "").replace(/\/+$/, "").toLowerCase();
  }
  private endpointModelKey(): string {
    return `${this.endpointKey()}::${(this.cfg.model || "").trim().toLowerCase()}`;
  }
  private isStreamUsageBlocked(): boolean {
    return OpenAIProvider.streamUsageBlocked || OpenAIProvider.streamUsageBlockedEndpoints.has(this.endpointKey());
  }
  private markStreamUsageBlocked(): void {
    OpenAIProvider.streamUsageBlockedEndpoints.add(this.endpointKey());
  }
  private isReasoningEffortBlocked(): boolean {
    return OpenAIProvider.reasoningEffortBlocked || OpenAIProvider.reasoningEffortBlockedEndpoints.has(this.endpointKey());
  }
  private markReasoningEffortBlocked(): void {
    OpenAIProvider.reasoningEffortBlockedEndpoints.add(this.endpointKey());
  }
  private isTemplateKwargsBlocked(): boolean {
    return OpenAIProvider.templateKwargsBlockedEndpoints.has(this.endpointKey());
  }
  private markTemplateKwargsBlocked(): void {
    OpenAIProvider.templateKwargsBlockedEndpoints.add(this.endpointKey());
  }
  private isToolChoiceRequiredBlocked(): boolean {
    return OpenAIProvider.toolChoiceRequiredBlockedEndpoints.has(this.endpointKey());
  }
  private markToolChoiceRequiredBlocked(): void {
    OpenAIProvider.toolChoiceRequiredBlockedEndpoints.add(this.endpointKey());
  }
  /** SAMPLER SELF-HEAL (live RCA 2026-11-05): NVIDIA NIM answers
   *  400 {"message":"Validation: Unsupported parameter(s): `rep_pen`"} for
   *  Kobold-style samplers (rep_pen/min_p/top_k) while local backends NEED
   *  them. The offending key names are parsed from the 400 body, stripped
   *  and the request retried in-flight. The map remembers WHERE each key
   *  was rejected ("cloud"|"local") so the strip only applies to endpoints
   *  of the same kind — switching cloud↔local in one session restores the
   *  key on the other side. */
  private static blockedSamplers = new Map<string, "cloud" | "local">();

  /** Full-jitter exponential backoff: base·2^attempt capped at 20s. */
  private backoffDelay(attempt: number): number {
    const base = Math.max(100, this.cfg.retryBaseMs ?? 800);
    const exp = Math.min(base * 2 ** attempt, 20_000);
    return Math.round(exp * (0.5 + Math.random() * 0.5));
  }

  private noteUsage(
    u:
      | {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
          prompt_cache_hit_tokens?: number;
        }
      | undefined,
  ): void {
    if (!u) return;
    USAGE.tokensIn += Number(u.prompt_tokens) || 0;
    USAGE.tokensOut += Number(u.completion_tokens) || 0;
    const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0) || 0;
    if (cached > 0) USAGE.cachedTokensIn = (USAGE.cachedTokensIn || 0) + cached;
  }

  /** Abort-aware sleep: a user Stop during a retry backoff must cut the
   *  wait IMMEDIATELY (the plain setTimeout slept up to 20s deaf). */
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

  /** POST the endpoint with retries. Returns the FINAL Response — the caller
   *  runs check() (so a 400 reaches the agent's context self-heal untouched).
   *  Retryable: 429/5xx statuses + transient network errors. A user stop
   *  (signal aborted) is NEVER retried. Per-attempt timeout via controller. */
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
      // Opt-in server-side spend/token ceiling: enforced BEFORE issuing the next HTTP call
      assertWithinBudget(USAGE, this.cfg.model, this.cfg.baseURL, this.cfg.budget);
      USAGE.requests++;
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      this.linkAbort(signal, controller, onExternalAbort);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetch(this.endpoint(), {
          method: "POST",
          headers: this.headers(),
          body: bodyStr,
          signal: controller.signal,
        });
        // UNIVERSAL 400 SELF-HEAL (bounded to 3 mutations per call; resp.clone()
        // preserves original body for check() if no heal applies):
        if (resp.status === 400 && selfHeals < 3) {
          const txt = await this.withBodyDeadline(resp.clone().text(), 5_000, "400 error body").catch(() => "");
          // (a) max_tokens -> max_completion_tokens conversion (OpenAI o1/o3/o4/gpt-5 & proxies)
          if (
            /"max_tokens"/.test(bodyStr) &&
            /max_completion_tokens/i.test(txt) &&
            /max_tokens/i.test(txt)
          ) {
            try {
              const obj = JSON.parse(bodyStr) as Record<string, unknown>;
              if (typeof obj.max_tokens === "number") {
                obj.max_completion_tokens = obj.max_tokens;
                delete obj.max_tokens;
                OpenAIProvider.maxCompletionTokensModels.add(this.endpointModelKey());
                bodyStr = JSON.stringify(obj);
                selfHeals++;
                attempt--;
                clearTimeout(timer);
                continue;
              }
            } catch { /* non-JSON body */ }
          }
          // (a1) max_tokens exceeds model ceiling ("must be <= 4096" / "maximum allowed is 4096")
          const clampMatch =
            /(?:max_tokens|max_completion_tokens)[^.\n]{0,80}?(?:<=|less than or equal to|at most|maximum(?: allowed)?(?: is)?|exceeds(?: the)?(?: max(?:imum)?)?(?: of)?)\s*(\d{3,6})/i.exec(
              txt,
            );
          if (clampMatch) {
            const cap = Number(clampMatch[1]);
            if (Number.isFinite(cap) && cap >= 256) {
              try {
                const obj = JSON.parse(bodyStr) as Record<string, unknown>;
                let clamped = false;
                if (typeof obj.max_tokens === "number" && obj.max_tokens > cap) {
                  obj.max_tokens = cap;
                  clamped = true;
                }
                if (typeof obj.max_completion_tokens === "number" && obj.max_completion_tokens > cap) {
                  obj.max_completion_tokens = cap;
                  clamped = true;
                }
                if (clamped) {
                  OpenAIProvider.maxTokenClampByEndpointModel.set(this.endpointModelKey(), cap);
                  bodyStr = JSON.stringify(obj);
                  selfHeals++;
                  attempt--;
                  clearTimeout(timer);
                  continue;
                }
              } catch { /* non-JSON body */ }
            }
          }
          // (a2) reasoning_effort rejection → strip once per endpoint, retry immediately
          if (
            !this.isReasoningEffortBlocked() &&
            /"reasoning_effort"/.test(bodyStr) && /reasoning_effort/i.test(txt)
          ) {
            this.markReasoningEffortBlocked();
            bodyStr = bodyStr.replace(/"reasoning_effort"\s*:\s*"(?:off|low|medium|high)"\s*,?/, "").replace(/,\s*([}\]])/, "$1");
            selfHeals++;
            attempt--;
            clearTimeout(timer);
            continue;
          }
          // (a3) chat_template_kwargs rejection → strip once per endpoint, retry immediately
          if (
            !this.isTemplateKwargsBlocked() &&
            /"chat_template_kwargs"/.test(bodyStr) && /chat_template_kwargs/i.test(txt)
          ) {
            this.markTemplateKwargsBlocked();
            try {
              const obj = JSON.parse(bodyStr) as Record<string, unknown>;
              delete obj.chat_template_kwargs;
              bodyStr = JSON.stringify(obj);
            } catch { /* fallback below */ }
            selfHeals++;
            attempt--;
            clearTimeout(timer);
            continue;
          }
          // (a4) tool_choice: "required" rejection → downgrade to "auto" once per endpoint, retry immediately
          if (
            !this.isToolChoiceRequiredBlocked() &&
            /"tool_choice"\s*:\s*"required"/.test(bodyStr) && /tool_choice/i.test(txt)
          ) {
            this.markToolChoiceRequiredBlocked();
            try {
              const obj = JSON.parse(bodyStr) as Record<string, unknown>;
              obj.tool_choice = "auto";
              bodyStr = JSON.stringify(obj);
            } catch { /* fallback below */ }
            selfHeals++;
            attempt--;
            clearTimeout(timer);
            continue;
          }
          // (b) Universal unsupported/unknown parameter stripping across OpenAI ('param'),
          //     NVIDIA (`param`), Groq/Together/Mistral ("param"), and Pydantic loc arrays.
          const isParamRejection =
            /Unsupported (?:parameter|value)|Unknown parameter|Unrecognized request argument|Extra inputs are not permitted|is not supported with this model|not allowed|invalid parameter/i.test(
              txt,
            );
          if (isParamRejection) {
            const STRIPPABLE_PARAMS = new Set([
              "temperature",
              "top_p",
              "top_k",
              "min_p",
              "rep_pen",
              "repeat_penalty",
              "frequency_penalty",
              "presence_penalty",
              "reasoning_effort",
              "chat_template_kwargs",
              "stream_options",
              "thinking",
            ]);
            const candidates = new Set<string>();
            for (const m of txt.matchAll(/[`'"]?([a-zA-Z_][a-zA-Z0-9_]*)[`'"]?/g)) {
              if (STRIPPABLE_PARAMS.has(m[1])) candidates.add(m[1]);
            }
            const kind = this.isLocalEndpoint() ? "local" : "cloud";
            let stripped = false;
            try {
              const obj = JSON.parse(bodyStr) as Record<string, unknown>;
              for (const n of candidates) {
                if (Object.prototype.hasOwnProperty.call(obj, n)) {
                  delete obj[n];
                  if (n === "reasoning_effort") this.markReasoningEffortBlocked();
                  else if (n === "chat_template_kwargs") this.markTemplateKwargsBlocked();
                  else if (n === "stream_options") this.markStreamUsageBlocked();
                  else if (n !== "temperature") OpenAIProvider.blockedSamplers.set(n, kind);
                  stripped = true;
                }
              }
              if (stripped) bodyStr = JSON.stringify(obj);
            } catch { /* body not JSON — nothing to strip */ }
            if (stripped) {
              selfHeals++;
              attempt--;
              clearTimeout(timer);
              continue;
            }
          }
        }
        if (OpenAIProvider.RETRYABLE_STATUS.has(resp.status) && attempt < maxAttempts - 1) {
          // Retry-After (seconds) is honored when the server sends one —
          // otherwise full-jitter exponential backoff
          const ra = Number(resp.headers.get("retry-after"));
          const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 20_000) : this.backoffDelay(attempt);
          USAGE.retries++;
          await this.sleepAbortable(wait, signal);
          continue;
        }
        return resp;
      } catch (e) {
        if (signal?.aborted || e instanceof BudgetExceededError) throw e; // user stop or hard spend cap — never retried
        const msg = String((e as Error)?.message || e);
        const transient =
          /terminated|fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|network|aborted|timeout/i.test(msg);
        lastErr = e;
        if (!transient || attempt >= maxAttempts - 1) throw e;
        USAGE.retries++;
        await this.sleepAbortable(this.backoffDelay(attempt), signal);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
      }
    }
    throw lastErr instanceof Error ? lastErr : new ProviderError("unreachable after retries");
  }

  /** Non-streaming completion (used as fallback and for titles).
   *  ROADMAP 0.3: hardened transport (retries/backoff) + usage capture. */
  async chat(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatChoice> {
    const resp = await this.fetchWithRetry(this.body(messages, false), signal, this.cfg.requestTimeoutMs);
    await this.check(resp);
    const json = await this.withBodyDeadline(resp.json() as Promise<object>, 120_000, "response body") as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string; reasoning?: string }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    this.noteUsage(json.usage);
    const choice = json.choices?.[0];
    // UNIVERSAL THINK-ROUTER (blocking path): same inline-<think> disease via
    // servers without reasoning extraction — split it into the reasoning
    // channel so chatAuto's fallback behaves identically to the stream path.
    const rawContent = choice?.message?.content ?? "";
    let contentText = rawContent;
    let reasoningText = choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? "";
    if (!reasoningText && /<think>/i.test(rawContent)) {
      const parts: string[] = [];
      contentText = rawContent.replace(/<think>([\s\S]*?)(?:<\/think>|$)/gi, (_s, inner: string) => {
        parts.push(inner);
        return "";
      });
      reasoningText = parts.join("\n").trim();
    }
    return {
      content: contentText,
      finishReason: choice?.finish_reason ?? null,
      reasoning: reasoningText,
      ...(json.usage?.prompt_tokens ? { promptTokens: json.usage.prompt_tokens } : {}),
    };
  }

  /** Native-tools completion (NON-streaming — empirical: KoboldCpp parses
   *  harmony tool_calls only in blocking requests). Used for gpt-oss/harmony
   *  models whose channel tool-calls die mid-stream otherwise.
   *  Harmony models legitimately think MINUTES per round (live: a >5min
   *  giant analysis round lost 7min of real work to a timeout abort) — so
   *  the request timeout is FLOORED to 10 minutes.
   *  ROADMAP 0.3: the bespoke 3-attempt loop moved INTO fetchWithRetry
   *  (unified backoff/jitter/Retry-After) — the honest failure contract
   *  ("model round failed 3× …") is preserved for the UI. */
  async chatTools(
    messages: ChatMessage[],
    tools: object[],
    signal?: AbortSignal,
  ): Promise<ChatChoice> {
    const timeout = Math.max(this.cfg.requestTimeoutMs, 600_000);
    const maxAttempts = Math.max(1, (this.cfg.retryAttempts ?? 2) + 1);
    let resp: Response;
    try {
      resp = await this.fetchWithRetry(this.body(messages, false, tools), signal, timeout);
    } catch (e) {
      if (signal?.aborted) throw e; // real user stop — keep the stop handling
      const msg = String((e as Error)?.message || e);
      const server5xx = e instanceof ProviderError && (e.status ?? 0) >= 500;
      throw new Error(
        `model round failed ${maxAttempts}× (${msg.slice(0, 100)}) — ` +
          (server5xx
            ? `the server rejected the model's output format (transient generation glitch — retry the task; updating llama.cpp to the latest release also helps)`
            : `the server dropped the connection. If this repeats, restart the model server.`),
      );
    }
    await this.check(resp);
    const json = await this.withBodyDeadline(resp!.json() as Promise<object>, 120_000, "response body") as {
      choices?: Array<{
        message?: {
          content?: string;
          reasoning_content?: string;
          reasoning?: string;
  /** Cryptographic signature for Anthropic Extended Thinking blocks (replayed verbatim
   *  on multi-turn tool calls so Anthropic validates interleaved thinking). */
  thinkingSignature?: string;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
            extra_content?: Record<string, unknown>;
          }>;
        };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    this.noteUsage(json.usage);
    const choice = json.choices?.[0];
    const toolCalls: NativeToolCall[] = (choice?.message?.tool_calls ?? []).map((t, i) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(t.function?.arguments || "{}") as Record<string, unknown>;
      } catch {
        if (isGemmaModel(this.cfg.model)) {
          args = parseGemmaArgsObject(t.function?.arguments || "") ?? {};
        } else {
          // DEEP AUDIT F12: mirror the stream path — a generation cap that cut
          // the arguments mid-JSON must surface the SPLIT guidance, not a
          // generic "missing parameter" error.
          args = { __truncated: true };
        }
      }
      return {
        id: t.id || `call_${i}`,
        name: t.function?.name || "",
        args,
        ...(t.extra_content && typeof t.extra_content === "object" ? { extraContent: t.extra_content } : {}),
      };
    }).filter((t) => t.name);
    const rawContent = choice?.message?.content ?? "";
    const gemma = isGemmaModel(this.cfg.model);
    const harmony = /\b(gpt-oss|harmony)\b/i.test(this.cfg.model);
    const gParsed = gemma ? decodeGemmaText(rawContent) : null;
    if (gemma && !toolCalls.length && gParsed?.toolCalls.length) {
      for (let i = 0; i < gParsed.toolCalls.length; i++) {
        toolCalls.push({ id: `gcall_${i}`, name: gParsed.toolCalls[i].name, args: gParsed.toolCalls[i].args });
      }
    }
    let reasoningText = choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? gParsed?.thoughtText ?? "";
    let cleanedContent = rawContent;
    if (!gemma && !harmony && !reasoningText) {
      if (/<think>/i.test(cleanedContent)) {
        const parts: string[] = [];
        cleanedContent = cleanedContent.replace(/<think>([\s\S]*?)(?:<\/think>|$)/gi, (_s, inner: string) => {
          parts.push(inner);
          return "";
        });
        reasoningText = parts.join("\n").trim();
      } else if (/<\/think>/i.test(cleanedContent)) {
        const closeIdx = cleanedContent.indexOf("</think>");
        reasoningText = cleanedContent.slice(0, closeIdx).trim();
        cleanedContent = cleanedContent.slice(closeIdx + 8);
      }
    }
    return {
      content: gemma
        ? OpenAIProvider.stripGemma(rawContent)
        : harmony
          ? OpenAIProvider.stripHarmony(rawContent)
          : cleanedContent.replace(/\[TASK STATE\][\s\S]*$/i, "").trim(),
      finishReason: choice?.finish_reason ?? null,
      ...(reasoningText ? { reasoning: reasoningText } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      rawContent,
      ...(json.usage?.prompt_tokens ? { promptTokens: json.usage.prompt_tokens } : {}),
    };
  }

  /** STREAMING native-tools completion — the anti-silence fix (user report
   *  30/10 02:xx: native rounds are non-streaming, so a 2-12 minute thinking
   *  round shows NOTHING in the UI). Streams content deltas (live narration),
   *  reasoning deltas (live 🧠 thought text) AND tool_call deltas (llama.cpp
   *  streams them as delta.tool_calls fragments accumulated by index).
   *  On ANY failure the agent falls back to blocking chatTools.
   *  ROADMAP 0.3: the CONNECT phase (fetch+status) now goes through
   *  fetchWithRetry — no byte has reached the caller yet, so retrying a
   *  500/429 there is safe. The READ phase stays tied to the outer abort
   *  contract via a race: user stop / timeout cancels the body immediately. */
  async chatToolsStream(
    messages: ChatMessage[],
    tools: object[],
    onDelta: (delta: string) => void,
    onThinkingDelta: (delta: string) => void,
    signal?: AbortSignal,
    onToolCallDelta?: (slot: ToolCallStreamDelta) => void,
  ): Promise<ChatChoice> {
    const timeout = Math.max(this.cfg.requestTimeoutMs, 600_000);
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    this.linkAbort(signal, controller, onExternalAbort);
    const timer = setTimeout(() => controller.abort(), timeout);
    let resp: Response | null = null;
    try {
      try {
        resp = await this.fetchWithRetry(this.body(messages, true, tools), signal, timeout);
        await this.check(resp);
      } catch (e) {
      // OLD BACKEND? A 400 that names stream_options = the usage field is
      // rejected — block it permanently and reconnect WITHOUT it (one-time
      // cost per process; the turn never sees this).
      if (
        e instanceof ProviderError && e.status === 400 &&
        /stream_options/i.test(e.message) && !this.isStreamUsageBlocked()
      ) {
        this.markStreamUsageBlocked();
        resp = await this.fetchWithRetry(this.body(messages, true, tools), signal, timeout);
        await this.check(resp);
      } else {
        throw e;
      }
    }
    if (!resp.body) throw new ProviderError("Empty response body from server");

      const readAll = async (): Promise<ChatChoice> => {
        const reader = resp!.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let content = "";
        let reasoning = "";
        let finishReason: string | null = null;
        let lastUsage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
        let loopCheckAt = 240;
        let contentLoopCheckAt = 400;
        let loopAborted = false;
        const gemma = isGemmaModel(this.cfg.model);
        const harmony = /\b(gpt-oss|harmony)\b/i.test(this.cfg.model);
        // UNIVERSAL THINK-ROUTER (native streaming parity): local backends that
        // emit inline `<think>...</think>` or orphan `</think>` in delta.content
        // (e.g. GLM-4.7, Qwen3, DeepSeek-R1 without reasoning extraction) route
        // cleanly into `reasoning` / `onThinkingDelta` instead of polluting content.
        let thinkCarry = "";
        let inThinkBlock = false;
        const holdback = (s: string, tag: string): { emit: string; carry: string } => {
          const lastLt = s.lastIndexOf("<");
          if (lastLt !== -1) {
            const partial = s.slice(lastLt);
            if (partial.length < tag.length && tag.startsWith(partial)) {
              return { emit: s.slice(0, lastLt), carry: partial };
            }
          }
          return { emit: s, carry: "" };
        };
        const emitNativeThinking = (part: string): void => {
          if (!part) return;
          reasoning += part;
          onThinkingDelta(part);
          if (reasoning.length >= loopCheckAt) {
            loopCheckAt = reasoning.length + 120;
            if (hasStreamRepetitionLoop(reasoning)) {
              reasoning = trimReasoningLoopTail(reasoning);
              finishReason = acc.size > 0 ? "stop" : "length";
              loopAborted = true;
              void reader.cancel().catch(() => { /* ignore */ });
            }
          }
        };
        const emitNativeContent = (part: string): void => {
          if (!part) return;
          content += part;
          onDelta(part);
          if (content.length >= contentLoopCheckAt) {
            contentLoopCheckAt = content.length + 240;
            if (hasContentRepetitionLoop(content) && !hasOpenToolBlock(content)) {
              const openIdx = content.lastIndexOf("<mtool>");
              const cut = openIdx !== -1 ? content.slice(0, openIdx) : content;
              const m = STUTTER_TRIM_RE.exec(cut);
              content = m && m.index !== undefined ? cut.slice(0, m.index) : cut;
              finishReason = acc.size > 0 || /<\/mtool>\s*$/.test(content) ? "stop" : "length";
              loopAborted = true;
              void reader.cancel().catch(() => { /* ignore */ });
            }
          }
        };
        const routeNativeContent = (deltaStr: string): void => {
          if (gemma || harmony) {
            emitNativeContent(deltaStr);
            return;
          }
          let buf = thinkCarry + deltaStr;
          thinkCarry = "";
          while (buf) {
            if (!inThinkBlock) {
              const open = buf.indexOf("<think>");
              const orphanClose = !content.includes("<mtool>") ? buf.indexOf("</think>") : -1;
              if (orphanClose !== -1 && (open === -1 || orphanClose < open)) {
                const pre = content + buf.slice(0, orphanClose);
                content = "";
                if (pre) emitNativeThinking(pre);
                buf = buf.slice(orphanClose + 8);
                continue;
              }
              if (open === -1) {
                const hbOpen = holdback(buf, "<think>");
                if (hbOpen.carry) {
                  emitNativeContent(hbOpen.emit);
                  thinkCarry = hbOpen.carry;
                  return;
                }
                if (!content.includes("<mtool>")) {
                  const hbClose = holdback(buf, "</think>");
                  if (hbClose.carry) {
                    emitNativeContent(hbClose.emit);
                    thinkCarry = hbClose.carry;
                    return;
                  }
                }
                emitNativeContent(buf);
                return;
              }
              if (open > 0) emitNativeContent(buf.slice(0, open));
              buf = buf.slice(open + 7);
              inThinkBlock = true;
            } else {
              const close = buf.indexOf("</think>");
              if (close === -1) {
                const hb = holdback(buf, "</think>");
                emitNativeThinking(hb.emit);
                thinkCarry = hb.carry;
                return;
              }
              if (close > 0) emitNativeThinking(buf.slice(0, close));
              buf = buf.slice(close + 8);
              inThinkBlock = false;
            }
          }
        };
        // tool_call fragments: index → accumulated {id, name, argsString, extraContent}
        const acc = new Map<number, { id: string; name: string; argsStr: string; extraContent?: Record<string, unknown> }>();
        let lastToolSlotIdx = -1;

        while (!loopAborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const raw of lines) {
            const line = raw.trim();
            if (!line || !line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (payload === "[DONE]") continue;
            try {
              const json = JSON.parse(payload) as {
                choices?: Array<{
                  delta?: {
                    content?: string;
                    reasoning?: string;
  /** Cryptographic signature for Anthropic Extended Thinking blocks (replayed verbatim
   *  on multi-turn tool calls so Anthropic validates interleaved thinking). */
  thinkingSignature?: string;
                    reasoning_content?: string;
                    tool_calls?: Array<{
                      index?: number;
                      id?: string;
                      function?: { name?: string; arguments?: string };
                      extra_content?: Record<string, unknown>;
                    }>;
                  };
                  finish_reason?: string | null;
                }>;
                usage?: { prompt_tokens?: number; completion_tokens?: number };
              };
              if (json.usage) { this.noteUsage(json.usage); lastUsage = json.usage; } // final include_usage chunk
              const ch = json.choices?.[0];
              const delta = ch?.delta;
              if (!delta) continue;
              if (typeof delta.content === "string" && delta.content) {
                routeNativeContent(delta.content);
                if (loopAborted) break;
              }
              const rd = delta.reasoning_content ?? delta.reasoning;
              if (typeof rd === "string" && rd) {
                emitNativeThinking(rd);
                if (loopAborted) break;
              }
              for (const tc of delta.tool_calls ?? []) {
                let idx: number;
                if (typeof tc.index === "number") {
                  idx = tc.index;
                } else if (tc.id && lastToolSlotIdx >= 0 && acc.get(lastToolSlotIdx)?.id && acc.get(lastToolSlotIdx)?.id !== tc.id) {
                  // Provider omitted tc.index on a new sequential tool_call id
                  idx = acc.size;
                } else {
                  idx = lastToolSlotIdx >= 0 ? lastToolSlotIdx : 0;
                }
                const slot = acc.get(idx) ?? { id: "", name: "", argsStr: "" };
                if (tc.id) slot.id = tc.id;
                if (tc.function?.name) slot.name += tc.function.name;
                if (tc.function?.arguments) slot.argsStr += tc.function.arguments;
                if (tc.extra_content && typeof tc.extra_content === "object") {
                  slot.extraContent = tc.extra_content;
                }
                acc.set(idx, slot);
                lastToolSlotIdx = idx;
                if (onToolCallDelta && (slot.name === "write" || slot.name === "edit") && tc.function?.arguments) {
                  onToolCallDelta({ index: idx, id: slot.id, name: slot.name, argsStr: slot.argsStr });
                }
              }
              if (ch?.finish_reason) finishReason = ch.finish_reason;
            } catch { /* malformed keep-alive line */ }
          }
        }
        if (thinkCarry) {
          if (inThinkBlock) emitNativeThinking(thinkCarry);
          else emitNativeContent(thinkCarry);
          thinkCarry = "";
        }
        const toolCalls: NativeToolCall[] = [...acc.values()]
          .filter((s) => s.name)
          .map((s, i) => {
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(s.argsStr || "{}") as Record<string, unknown>;
            } catch {
              const gArgs = gemma ? parseGemmaArgsObject(s.argsStr || "") : null;
              if (gArgs) {
                args = gArgs;
              } else {
                // TRUNCATED ARGUMENTS (live E2E 30/10 06:18-08:23: 5× write {}
                // — the generation cap cut the streamed arguments mid-JSON, and
                // each empty-args round burned the malformed budget to death).
                // Mark it: execToolCall's __truncated branch returns the SPLIT
                // guidance instead of a generic "missing parameter" error.
                args = { __truncated: true };
              }
            }
            return {
              id: s.id || `call_${i}`,
              name: s.name,
              args,
              ...(s.extraContent ? { extraContent: s.extraContent } : {}),
            };
          });
        const gParsed = gemma ? decodeGemmaText(content) : null;
        if (gemma && !toolCalls.length && gParsed?.toolCalls.length) {
          for (let i = 0; i < gParsed.toolCalls.length; i++) {
            toolCalls.push({ id: `gcall_${i}`, name: gParsed.toolCalls[i].name, args: gParsed.toolCalls[i].args });
          }
        }
        if (gemma && !reasoning && gParsed?.thoughtText) {
          reasoning = gParsed.thoughtText;
          onThinkingDelta(gParsed.thoughtText);
        }
        return {
          content: gemma
            ? OpenAIProvider.stripGemma(content)
            : harmony
              ? OpenAIProvider.stripHarmony(content)
              : content.replace(/\[TASK STATE\][\s\S]*$/i, "").trim(),
          finishReason: finishReason,
          reasoning,
          ...(toolCalls.length ? { toolCalls } : {}),
          rawContent: content,
          ...(lastUsage?.prompt_tokens ? { promptTokens: lastUsage.prompt_tokens } : {}),
        };
      };
      // READ-ABORT RACE: the body stream belongs to fetchWithRetry's internal
      // attempt controller (gone once headers landed) — the outer abort
      // contract (user stop / stall timeout) is enforced here instead.
      const abortP = new Promise<never>((_, rej) => {
        const bail = () => rej(new ProviderError("stream aborted (user stop or timeout)", 0));
        if (controller.signal.aborted) bail();
        else controller.signal.addEventListener("abort", bail, { once: true });
      });
      try {
        return await Promise.race([readAll(), abortP]);
      } catch (e) {
        try { await resp.body.cancel(); } catch { /* already closed */ }
        throw e;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  /** Streaming completion. Calls onToken as text arrives; resolves with full text. */
  async chatStream(
    messages: ChatMessage[],
    onToken: (delta: string) => void,
    signal?: AbortSignal,
    onThinkingDelta?: (delta: string) => void,
  ): Promise<ChatChoice> {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    this.linkAbort(signal, controller, onExternalAbort);
    const timer = setTimeout(() => controller.abort(), this.cfg.requestTimeoutMs);
    try {
      // DEEP AUDIT P1-2: the connect phase goes through fetchWithRetry (the
      // raw fetch here bypassed retries AND usage accounting entirely, so
      // text-protocol rounds never fed the tokCorrection EMA). The read
      // phase stays under the outer abort contract below.
      let resp: Response;
      try {
        resp = await this.fetchWithRetry(this.body(messages, true), signal, this.cfg.requestTimeoutMs);
        await this.check(resp);
      } catch (e) {
        // OLD BACKEND? A 400 naming stream_options = the usage field is
        // rejected — block it permanently and reconnect WITHOUT it once.
        if (
          e instanceof ProviderError && e.status === 400 &&
          /stream_options/i.test(e.message) && !this.isStreamUsageBlocked()
        ) {
          this.markStreamUsageBlocked();
          resp = await this.fetchWithRetry(this.body(messages, true), signal, this.cfg.requestTimeoutMs);
          await this.check(resp);
        } else {
          throw e;
        }
      }
      if (!resp.body) throw new ProviderError("Empty response body from server");

      // READ-ABORT RACE (2026-11-05 user report: Stop took ~57s to land,
      // measured live — deltas kept flowing until the model finished its
      // sentence). The body stream belongs to fetchWithRetry's per-attempt
      // controller, whose abort link is REMOVED the moment headers land —
      // so a user stop during the READ phase never reached this loop. Mirror
      // chatToolsStream: race the read against the outer abort controller
      // and cancel the body the moment it fires.
      const readAll = async (): Promise<ChatChoice> => {
      const reader = resp!.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let content = "";
      let reasoning = "";
      let finishReason: string | null = null;
      let lastPromptTokens: number | undefined;
      let loopCheckAt = 240;
      let contentLoopCheckAt = 400;
      let loopAborted = false;

      // ── UNIVERSAL THINK-ROUTER (2026-11-05 user request: the card UI must
      // work for EVERY model, not just gemma/gpt-oss) ── thinking models
      // served by backends WITHOUT reasoning extraction (LM Studio / Ollama
      // with some chat templates) deliver their reasoning INLINE in content
      // as <think>…</think> instead of the reasoning channel. The UI then
      // never saw a 🧠 Thought card and the raw think text flooded the chat
      // bubble. Route those spans to the reasoning channel for EVERY
      // text-protocol model: same Thought cards, clean content, and think
      // drafts stay out of the <mtool> scanner + history. The harmony/gemma
      // families run chatToolsStream with their own decoders — untouched.
      let thinkCarry = "";
      let inThinkBlock = false;
      const holdback = (s: string, tag: string): { emit: string; carry: string } => {
        // a tag may be SPLIT across deltas ("<thi" + "nk>") — hold a partial back
        const lastLt = s.lastIndexOf("<");
        if (lastLt !== -1) {
          const partial = s.slice(lastLt);
          if (partial.length < tag.length && tag.startsWith(partial)) {
            return { emit: s.slice(0, lastLt), carry: partial };
          }
        }
        return { emit: s, carry: "" };
      };
      const emitContent = (part: string): void => {
        if (!part) return;
        content += part;
        onToken(part);
        if (content.length >= contentLoopCheckAt) {
          contentLoopCheckAt = content.length + 240;
          if (hasContentRepetitionLoop(content) && !hasOpenToolBlock(content)) {
            const openIdx = content.lastIndexOf("<mtool>");
            const cut = openIdx !== -1 ? content.slice(0, openIdx) : content;
            const m = STUTTER_TRIM_RE.exec(cut);
            content = m && m.index !== undefined ? cut.slice(0, m.index) : cut;
            finishReason = content.includes("</mtool>") ? "stop" : "length";
            loopAborted = true;
            void reader.cancel().catch(() => { /* already closed */ });
          }
        }
      };
      const emitThinking = (part: string): void => {
        if (!part) return;
        reasoning += part;
        onThinkingDelta?.(part);
        if (reasoning.length >= loopCheckAt) {
          loopCheckAt = reasoning.length + 120;
          if (hasStreamRepetitionLoop(reasoning)) {
            reasoning = trimReasoningLoopTail(reasoning);
            finishReason = content.includes("</mtool>") ? "stop" : "length";
            loopAborted = true;
            void reader.cancel().catch(() => { /* already closed */ });
          }
        }
      };
      const routeContent = (delta: string): void => {
        let buf = thinkCarry + delta;
        thinkCarry = "";
        while (buf) {
          if (!inThinkBlock) {
            const open = buf.indexOf("<think>");
            // ORPHAN </think> (GLM-4.7 / DeepSeek-R1 / QwQ templates on llama-server):
            // some GGUF chat templates prefill `<think>` inside the prompt itself, so
            // delta.content starts directly with reasoning prose and ends with a bare
            // `</think>` without a preceding `<think>`. Reclassify everything emitted
            // before that orphan `</think>` as reasoning and keep only the real reply!
            const orphanClose = !content.includes("<mtool>") ? buf.indexOf("</think>") : -1;
            if (orphanClose !== -1 && (open === -1 || orphanClose < open)) {
              const pre = content + buf.slice(0, orphanClose);
              content = "";
              if (pre) emitThinking(pre);
              buf = buf.slice(orphanClose + 8);
              continue;
            }
            if (open === -1) {
              const hbOpen = holdback(buf, "<think>");
              if (hbOpen.carry) {
                emitContent(hbOpen.emit);
                thinkCarry = hbOpen.carry;
                return;
              }
              if (!content.includes("<mtool>")) {
                const hbClose = holdback(buf, "</think>");
                if (hbClose.carry) {
                  emitContent(hbClose.emit);
                  thinkCarry = hbClose.carry;
                  return;
                }
              }
              emitContent(buf);
              return;
            }
            if (open > 0) emitContent(buf.slice(0, open));
            buf = buf.slice(open + 7);
            inThinkBlock = true;
          } else {
            const close = buf.indexOf("</think>");
            if (close === -1) {
              const hb = holdback(buf, "</think>");
              emitThinking(hb.emit);
              thinkCarry = hb.carry;
              return;
            }
            if (close > 0) emitThinking(buf.slice(0, close));
            buf = buf.slice(close + 8);
            inThinkBlock = false;
          }
        }
      };
      // stream end: a held-back partial tag, or a think block the model never
      // closed (token cut mid-thinking) — flush to the right channel
      const flushThinkRouter = (): void => {
        if (!thinkCarry) return;
        if (inThinkBlock) emitThinking(thinkCarry);
        else emitContent(thinkCarry);
        thinkCarry = "";
      };

      while (!loopAborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // SSE frames are separated by newlines; some servers don't use "data: " prefix pairs consistently
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.trim();
          if (!line || !line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") continue;
          try {
            const json = JSON.parse(payload) as {
              choices?: Array<{
                delta?: { content?: string; reasoning?: string; reasoning_content?: string };
                finish_reason?: string | null;
              }>;
              usage?: { prompt_tokens?: number; completion_tokens?: number };
            };
            // DEEP AUDIT P1-2: the final include_usage chunk feeds noteUsage
            // AND the agent's tokCorrection calibration (promptTokens).
            if (json.usage) { this.noteUsage(json.usage); lastPromptTokens = json.usage.prompt_tokens; }
            const choice = json.choices?.[0];
            // content deltas go through the UNIVERSAL THINK-ROUTER (see above)
            const delta = choice?.delta?.content;
            if (typeof delta === "string" && delta) {
              routeContent(delta);
              if (loopAborted) break;
            }
            // reasoning channel (Kobold: `reasoning_content`, others: `reasoning`)
            const rdelta = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
            if (typeof rdelta === "string" && rdelta) {
              emitThinking(rdelta);
              if (loopAborted) break;
            }
            if (choice?.finish_reason) finishReason = choice.finish_reason;
          } catch {
            // ignore malformed keep-alive lines
          }
        }
      }
      flushThinkRouter();
      return {
        content, finishReason, reasoning,
        ...(lastPromptTokens ? { promptTokens: lastPromptTokens } : {}),
      };
      }; // end readAll
      const abortP = new Promise<never>((_, rej) => {
        const bail = () => rej(
          signal?.aborted
            ? new ProviderError("aborted (user stop)", 499)
            : new ProviderError(`Request timed out after ${this.cfg.requestTimeoutMs / 1000}s`),
        );
        if (controller.signal.aborted) bail();
        else controller.signal.addEventListener("abort", bail, { once: true });
      });
      try {
        return await Promise.race([readAll(), abortP]);
      } catch (e) {
        try { await resp.body.cancel(); } catch { /* already closed */ }
        throw e;
      }
    } catch (e) {
      if (controller.signal.aborted) {
        if (signal?.aborted) throw new ProviderError("aborted", 499);
        throw new ProviderError(`Request timed out after ${this.cfg.requestTimeoutMs / 1000}s`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  /** Try streaming, fall back to blocking call if the server can't stream. */
  async chatAuto(
    messages: ChatMessage[],
    onToken: (delta: string) => void,
    signal?: AbortSignal,
    onThinkingDelta?: (delta: string) => void,
  ): Promise<ChatChoice> {
    try {
      return await this.chatStream(messages, onToken, signal, onThinkingDelta);
    } catch (e) {
      if (e instanceof ProviderError && (String(e.message).includes("timed out") || e.status === 499)) throw e;
      // DETERMINISTIC HTTP REJECTIONS ARE NOT FALLBACK CANDIDATES:
      // DEEP AUDIT F7 — a 400 is a deterministic body rejection; replaying
      // the identical body via chat() is a guaranteed second 400 plus a full
      // ~20k-token re-prefill on a local server. Generalized (live RCA
      // 2026-11-12): ANY ProviderError with a real HTTP status means the
      // endpoint ANSWERED — the port-hijack 501 used to burn a second doomed
      // blocking POST (its own access log shows four) before dying. The
      // stream/blocking fallback exists only for transport/protocol failures
      // (fetchWithRetry already applied the retry policy before this point).
      if (e instanceof ProviderError && (e.status ?? 0) >= 400) throw e;
      // Server may not support SSE → retry non-streaming
      const choice = await this.chat(messages, signal);
      if (choice.reasoning) onThinkingDelta?.(choice.reasoning);
      if (choice.content) onToken(choice.content);
      return choice;
    }
  }

  /** Ping the server and list available models (for /models and --check). */
  async listModels(): Promise<string[]> {
    const profile = resolveProviderProfile(this.cfg.baseURL);
    const url = profile?.modelsUrl ? profile.modelsUrl(this.cleanBaseURL()) : `${this.cleanBaseURL()}/models`;
    const reqHeaders = profile?.modelsHeaders
      ? { "Content-Type": "application/json", ...profile.modelsHeaders(this.cfg.apiKey) }
      : this.headers();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetch(url, {
        headers: reqHeaders,
        signal: controller.signal,
      });
      if (!resp.ok) throw new ProviderError(`HTTP ${resp.status}`, resp.status);
      const raw = (await resp.json()) as unknown;
      const items: Array<{ id?: string; name?: string }> = Array.isArray(raw)
        ? (raw as Array<{ id?: string; name?: string }>)
        : Array.isArray((raw as { data?: unknown })?.data)
          ? ((raw as { data: Array<{ id?: string; name?: string }> }).data)
          : Array.isArray((raw as { models?: unknown })?.models)
            ? ((raw as { models: Array<{ id?: string; name?: string }> }).models)
            : [];
      const prefix = profile?.stripModelPrefix || "";
      return items
        .map((m) => String(m.id || m.name || "").trim())
        .filter(Boolean)
        .map((id) => (prefix && id.startsWith(prefix) ? id.slice(prefix.length) : id));
    } finally {
      clearTimeout(timer);
    }
  }
}
