/* ── GEMMA DECODER — dedicated deterministic parser & recovery subsystem for
 *  the Gemma family (Gemma 4 / Gemma 3), cleanly separated from Harmony.
 *
 *  Gemma 4's native chat template uses:
 *   - Thinking channel: `<|channel>thought\n…<channel|>` (enabled by `<|think|>`)
 *   - Tool declarations: `<|tool>declaration:NAME{…}<tool|>`
 *   - Tool calls: `<|tool_call>call:NAME{key:<|"|>val<|"|>}<tool_call|>`
 *   - Tool responses: `<|tool_response>response:NAME{…}<tool_response|>`
 *   - Turn framing: `<|turn>system|user|model|tool\n…<turn|>`
 *
 *  When llama-server runs in native tool mode (`tools:` array), it normally
 *  splits `<|channel>thought…<channel|>` into `delta.reasoning_content` and
 *  `<|tool_call>call:…<tool_call|>` into `delta.tool_calls`. However, if a
 *  backend (or truncated stream / fallback) leaks raw Gemma tokens or
 *  `<|"|>`-delimited arguments into `content` or `reasoning`, this module:
 *   1. Lifts `<|channel>thought…<channel|>` into structured `thought` segments.
 *   2. Lifts `<|tool_call>call:NAME{…}<tool_call|>` into `toolCalls`, converting
 *      Gemma's `<|"|>…<|"|>` string delimiters and unquoted keys into valid JSON.
 *   3. Strips all Gemma control markers from `finalText` so internal tags never
 *      pollute the chat UI or conversation history. ── */

export type GemmaChannel = "thought" | "tool_call" | "final" | "unknown";

export interface GemmaToolCall {
  name: string;
  argsRaw: string; // normalized JSON string
  args: Record<string, unknown>;
}

export interface GemmaSegment {
  channel: GemmaChannel;
  text: string;
  toolCall?: GemmaToolCall;
}

export interface GemmaParse {
  segments: GemmaSegment[];
  /** Final-channel text, cleaned of all Gemma control tokens and tool calls. */
  finalText: string;
  /** Extracted thought-channel text (from `<|channel>thought…<channel|>`). */
  thoughtText: string;
  /** True when any Gemma channel/control structure was detected. */
  hasGemma: boolean;
  /** True when Gemma structure was present with no final user-facing text. */
  hasLeak: boolean;
  /** Tool-call candidates recovered from `<|tool_call>call:…<tool_call|>`. */
  toolCalls: GemmaToolCall[];
}

/** Detect Gemma 4 / modern Gemma tool-capable models while keeping legacy
 *  `gemma-2-*` test fixtures on the classic text path. */
export function isGemmaModel(model: string): boolean {
  return /\bgemma(?!-?2\b)/i.test(model ?? "");
}

/** Convert Gemma 4's `{key:<|"|>val<|"|>,num:1}` argument payload (or standard
 *  JSON) into a normalized JSON object. */
export function parseGemmaArgsObject(rawObj: string): Record<string, unknown> | null {
  const trimmed = (rawObj ?? "").trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  // 1. Fast path: already valid JSON
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch { /* fall through to Gemma <|"|> converter */ }

  // 2. Replace `<|"|>...<|"|>` string literals with properly escaped JSON strings,
  //    then quote unquoted identifier keys (`{path:"a.py",count:1}` → `{"path":"a.py","count":1}`).
  const literals: string[] = [];
  const withPlaceholders = trimmed.replace(/<\|"\|>([\s\S]*?)<\|"\|>/g, (_m, inner: string) => {
    const idx = literals.length;
    literals.push(JSON.stringify(inner));
    return `__GEMMA_STR_${idx}__`;
  });

  // Quote unquoted keys after `{` or `,`
  const quotedKeys = withPlaceholders.replace(
    /([{,]\s*)([A-Za-z_][\w.-]*)\s*:/g,
    '$1"$2":',
  );

  const restored = quotedKeys.replace(/__GEMMA_STR_(\d+)__/g, (_m, idxStr: string) => {
    return literals[Number(idxStr)] ?? '""';
  });

  try {
    const parsed = JSON.parse(restored);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch { /* ignore malformed payload */ }
  return null;
}

/** Balanced-brace scan starting at `openIdx` (handles both `<|"|>...<|"|>` and `"..."`). */
function balancedGemmaBraces(text: string, openIdx: number): string | null {
  const start = text.indexOf("{", openIdx);
  if (start < 0) return null;
  let depth = 0;
  let inJsonStr = false;
  let inGemmaStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    if (inGemmaStr) {
      if (text.startsWith('<|"|>', i)) {
        inGemmaStr = false;
        i += 4;
      }
      continue;
    }
    if (text.startsWith('<|"|>', i)) {
      inGemmaStr = true;
      i += 4;
      continue;
    }
    const c = text[i];
    if (esc) { esc = false; continue; }
    if (c === "\\") { esc = true; continue; }
    if (inJsonStr) {
      if (c === '"') inJsonStr = false;
      continue;
    }
    if (c === '"') { inJsonStr = true; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Extract `<|tool_call>call:NAME{...}<tool_call|>` or bare `call:NAME{...}`
 *  candidates from a Gemma payload. */
export function extractGemmaToolCalls(raw: string): GemmaToolCall[] {
  if (!raw || (!raw.includes("call:") && !raw.includes("<|tool_call"))) return [];
  const out: GemmaToolCall[] = [];
  const re = /(?:<\|tool_call\|?>\s*)?\bcall:([A-Za-z_][\w.]*)\s*(?=\{)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const name = m[1].replace(/^functions\./i, "").replace(/^tools?\./i, "").trim();
    const bracePos = m.index + m[0].length;
    const rawObj = balancedGemmaBraces(raw, bracePos);
    if (!rawObj) continue;
    const args = parseGemmaArgsObject(rawObj);
    if (args) {
      out.push({ name, argsRaw: JSON.stringify(args), args });
      re.lastIndex = bracePos + rawObj.length;
    }
  }
  return out;
}

/** Decode raw Gemma model output into structured thought/tool_call/final segments. */
export function decodeGemmaText(raw: string): GemmaParse {
  const text = raw ?? "";
  const segments: GemmaSegment[] = [];
  const toolCalls: GemmaToolCall[] = [];
  let hasGemma = false;

  let rest = text;

  // 1. Lift canonical `<|channel>thought\n...<channel|>` blocks (also unclosed at end of stream)
  const thoughtRe = /<\|channel\|?>\s*thought\b\s*([\s\S]*?)(?:<channel\|>|<\|channel_end\|>|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = thoughtRe.exec(text)) !== null) {
    hasGemma = true;
    const thoughtBody = m[1].trim();
    if (thoughtBody) {
      segments.push({ channel: "thought", text: thoughtBody });
    }
  }
  if (hasGemma) {
    rest = rest.replace(thoughtRe, "\n");
  }

  // Also lift `<think>...</think>` if emitted by a variant template
  const thinkTagRe = /<think>([\s\S]*?)(?:<\/think>|$)/gi;
  while ((m = thinkTagRe.exec(rest)) !== null) {
    hasGemma = true;
    const body = m[1].trim();
    if (body) segments.push({ channel: "thought", text: body });
  }
  rest = rest.replace(thinkTagRe, "\n");

  // 2. Lift `<|tool_call>call:NAME{...}<tool_call|>` blocks
  if (rest.includes("<|tool_call") || rest.includes("call:")) {
    const extracted = extractGemmaToolCalls(rest);
    if (extracted.length) {
      hasGemma = true;
      for (const tc of extracted) {
        toolCalls.push(tc);
        segments.push({ channel: "tool_call", text: "", toolCall: tc });
      }
      rest = rest.replace(/<\|tool_call\|?>[\s\S]*?(?:<tool_call\|>|<\|tool_call_end\|>|$)/g, "\n");
    }
  }

  // 3. Strip Gemma turn/tool control markers from the remaining text
  if (/<\|?(?:turn|think|tool|channel|")\|?>/.test(rest)) {
    hasGemma = true;
  }
  const cleaned = rest
    .replace(/<\|tool_response\|?>[\s\S]*?(?:<tool_response\|>|$)/g, "")
    .replace(/<\|tool\|?>[\s\S]*?(?:<tool\|>|$)/g, "")
    .replace(/<\|turn\|?>\s*(?:system|user|model|assistant|tool)\b\s*/gi, "")
    .replace(/<turn\|>|<\|think\|?>|<\|channel\|?>\s*thought\b|<channel\|>|<\|"\|>/gi, "")
    .replace(/<\/html\s*>/gi, "")
    .trim();

  if (cleaned) {
    segments.push({ channel: "final", text: cleaned });
  }

  const thoughtText = segments
    .filter((s) => s.channel === "thought")
    .map((s) => s.text)
    .filter(Boolean)
    .join("\n")
    .trim();

  const rawFinalText = segments
    .filter((s) => s.channel === "final" || s.channel === "unknown")
    .map((s) => s.text)
    .filter(Boolean)
    .join("\n")
    .trim();

  const finalText = rawFinalText.replace(/\[TASK STATE\][\s\S]*$/i, "").trim();

  const hasLeak = hasGemma && !finalText;

  return { segments, finalText, thoughtText, hasGemma, hasLeak, toolCalls };
}

