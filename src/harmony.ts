/* ── HARMONY DECODER (ROADMAP 1.7) — one deterministic parser for the gpt-oss
 *  channel format as it ACTUALLY reaches CanAgent through KoboldCpp.
 *
 *  Reference: github.com/openai/harmony (see REFS.md). The trained format is
 *  `<|start|>assistant<|channel|>analysis|commentary|final<|message|>…<|end|>`,
 *  with tool calls on the commentary channel addressed `to=functions.<name>`.
 *  Kobold sometimes keeps the tokens intact, sometimes STRIPS them and glues
 *  the channel words wet into the text ("commentaryWe need…", "finalتم…",
 *  "…code.assistantcommentary to=functions.write code{…}") — every one of
 *  those shapes has been observed live and is handled here.
 *
 *  Two stages:
 *   A. CANONICAL — full-token segments are lifted first (their channel is
 *      unambiguous; payloads may contain anything).
 *   B. MARKERLESS — the remainder is scanned for channel-word BOUNDARIES
 *      (strict rules: glued-to-previous-word, wet-glue to capital/Arabic,
 *      followed by `to=`, chunk start). Mid-sentence words like "the final
 *      answer" are NEVER boundaries — a space before the word and a
 *      lowercase continuation disqualify it.
 *
 *  Output: structured segments + the clean final text + tool-call candidates
 *  + leak flags. Consumers: OpenAIProvider.stripHarmony / leak detection;
 *  the agent's tool-recovery (extractHarmonyTel) stays on top of this. ── */

export type HarmonyChannel = "analysis" | "commentary" | "final" | "unknown";

export interface HarmonyToolCall {
  name: string;
  argsRaw: string; // balanced JSON text (not parsed here)
}

export interface HarmonySegment {
  channel: HarmonyChannel;
  text: string;
  recipient?: string; // commentary: the to=functions.<name> target
  toolCall?: HarmonyToolCall;
}

export interface HarmonyParse {
  segments: HarmonySegment[];
  /** Final-channel text, cleaned ("" when the reply is pure channel junk). */
  finalText: string;
  /** Harmony structure detected at all (markers or wet-glued channel words). */
  hasHarmony: boolean;
  /** Channel junk with NO final content — the classic "drop entirely" case. */
  hasLeak: boolean;
  /** Tool-call candidates found on the commentary channel. */
  toolCalls: HarmonyToolCall[];
}

const SEP = "\u0001";
const CHANNEL_WORDS = ["analysis", "commentary", "final", "assistant"] as const;

/** Balanced-brace scan (string/escape aware) from the first `{` at/after i. */
function balancedJson(t: string, i: number): string | null {
  const open = t.indexOf("{", i);
  if (open < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let k = open; k < t.length; k++) {
    const c = t[k];
    if (esc) { esc = false; continue; }
    if (c === "\\") { esc = true; continue; }
    if (inStr) { if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return t.slice(open, k + 1); }
  }
  return null;
}

/** Pull `to=functions.NAME … {json}` tool-call candidates out of a
 *  commentary payload. Mirrors the live shapes: `code{…}`, bare `{…}`,
 *  and the glued `writecommentary code{…}` tail. */
function extractCommentaryToolCalls(payload: string): Array<{ name: string; argsRaw: string; recipient?: string }> {
  const out: Array<{ name: string; argsRaw: string; recipient?: string }> = [];
  const re = /(?:to|tool)\s*=\s*(?:functions\.)?([A-Za-z_][\w.]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(payload)) !== null) {
    let name = m[1].replace(/^functions\./i, "").replace(/^tools?\./i, "").replace(/(commentary|analysis)$/i, "");
    const after = payload.slice(m.index + m[0].length, m.index + m[0].length + 4000);
    const json = balancedJson(after, 0);
    if (json) {
      out.push({ name, argsRaw: json, recipient: m[1] });
      re.lastIndex = m.index + m[0].length + (after.indexOf(json)) + json.length;
    }
  }
  return out;
}

/** Stage B — markerless channel-word boundaries inside one chunk. */
function markerlessBoundaries(chunk: string): Array<{ at: number; textAt: number; channel: HarmonyChannel }> {
  const bounds: Array<{ at: number; textAt: number; channel: HarmonyChannel }> = [];
  const re = /(analysis|commentary|final|assistant)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(chunk)) !== null) {
    const word = m[1];
    const i = m.index;
    const before = i > 0 ? chunk[i - 1] : "";
    const after = chunk.slice(i + word.length);
    const gluedBefore = i > 0 && !/\s/.test(before);
    const wetAfter = /^[A-Z\u0600-\u06FF*_`<{]/.test(after);
    const toAfter = /^\s*\(?\s*to\s*=/.test(after);
    const chanAfter = word === "assistant" && /^(analysis|commentary|final|assistant)/.test(after);
    const atStart = i === 0;
    let isBoundary = false;
    // "assistant" is a ROLE word: followed by another channel word it defers
    // to that channel; followed by CONTENT (Arabic/capital) the content after
    // it is the actual reply → final (live: "…pyassistantعذرًا على الإرباك").
    let channel: HarmonyChannel =
      word === "assistant" ? (/^(analysis|commentary|final|assistant)/.test(after) ? "commentary" : "final") : (word as HarmonyChannel);
    if (atStart && (wetAfter || toAfter || chunk === word)) { isBoundary = true; }
    else if (gluedBefore && (wetAfter || toAfter || chanAfter)) { isBoundary = true; }
    else if (toAfter) { isBoundary = true; }
    if (isBoundary) {
      // "assistant" followed by another channel word → the channel word wins
      let at = i;
      if (word === "assistant") {
        const next = /^(analysis|commentary|final|assistant)/.exec(after);
        if (next) at = i + next.index + next[0].length; // boundary AT the channel word
      }
      const textAt = at + (/^(analysis|commentary|final|assistant)/.test(chunk.slice(at)) ? (chunk.slice(at).match(/^(analysis|commentary|final|assistant)/)![0].length) : word.length);
      bounds.push({ at, textAt, channel });
      re.lastIndex = at + (at === i ? word.length : 0);
    }
  }
  // dedupe overlaps, keep order
  return bounds.filter((b, idx) => idx === 0 || b.at > bounds[idx - 1].at);
}

function segmentize(chunk: string, channel: HarmonyChannel, segments: HarmonySegment[], toolCalls: HarmonyToolCall[]): boolean {
  const bounds = markerlessBoundaries(chunk);
  if (!bounds.length) {
    if (chunk.trim()) segments.push({ channel, text: chunk.trim() });
    return false;
  }
  // leading text before the first boundary keeps the inherited channel
  const first = bounds[0];
  if (first.at > 0 && chunk.slice(0, first.at).trim()) {
    segments.push({ channel, text: chunk.slice(0, first.at).trim() });
  }
  for (let b = 0; b < bounds.length; b++) {
    const from = bounds[b].textAt;
    const to = b + 1 < bounds.length ? bounds[b + 1].at : chunk.length;
    let payload = chunk.slice(from, to);
    const seg: HarmonySegment = { channel: bounds[b].channel, text: "" };
    if (seg.channel === "commentary") {
      const calls = extractCommentaryToolCalls(payload);
      if (calls.length) {
        seg.toolCall = { name: calls[0].name, argsRaw: calls[0].argsRaw };
        seg.recipient = calls[0].recipient;
        for (const c of calls) toolCalls.push({ name: c.name, argsRaw: c.argsRaw });
        // the text around the call payload still matters (preambles)
        payload = payload.replace(/(?:to|tool)\s*=\s*(?:functions\.)?[A-Za-z_][\w.]*/g, "").trim();
        const jsonStart = payload.indexOf(calls[0].argsRaw.slice(0, 12));
        if (jsonStart >= 0) payload = (payload.slice(0, jsonStart) + payload.slice(jsonStart + calls[0].argsRaw.length)).trim();
        seg.text = payload.replace(/^code\b/, "").trim();
        segments.push(seg);
        continue;
      }
    }
    seg.text = payload.trim();
    segments.push(seg);
  }
  return true;
}

/** Decode one raw model output (post-Kobold) into structured harmony. */
export function decodeHarmonyText(raw: string): HarmonyParse {
  const text = raw ?? "";
  const segments: HarmonySegment[] = [];
  const toolCalls: HarmonyToolCall[] = [];

  // STAGE A — CANONICAL: lift every full-token segment with its channel.
  let rest = text;
  const canonRe = /<\|channel\|>\s*(analysis|commentary|final|assistant)\s*<\|message\|>([\s\S]*?)(?=<\|end\|>|<\|return\|>|<\|start\|>|$)/gi;
  let m: RegExpExecArray | null;
  const canon: Array<{ channel: HarmonyChannel; payload: string }> = [];
  while ((m = canonRe.exec(text)) !== null) {
    canon.push({ channel: m[1].toLowerCase() as HarmonyChannel, payload: m[2] });
  }
  if (canon.length) {
    // remove the canonical segments from the remainder (replace with SEP so
    // glued residue around them still gets scanned in stage B)
    rest = text.replace(canonRe, SEP);
    for (const c of canon) {
      let payload = c.payload;
      let toolCall: HarmonyToolCall | undefined;
      let recipient: string | undefined;
      if (c.channel === "commentary") {
        const calls = extractCommentaryToolCalls(payload);
        if (calls.length) {
          toolCall = { name: calls[0].name, argsRaw: calls[0].argsRaw };
          recipient = calls[0].recipient;
          for (const tc of calls) toolCalls.push(tc);
          payload = payload.replace(/(?:to|tool)\s*=\s*(?:functions\.)?[A-Za-z_][\w.]*/g, "").trim();
          const j = payload.indexOf(calls[0].argsRaw.slice(0, 12));
          if (j >= 0) payload = (payload.slice(0, j) + payload.slice(j + calls[0].argsRaw.length)).trim();
          payload = payload.replace(/^code\b/, "").trim();
        }
      }
      segments.push({ channel: c.channel, text: payload.trim(), toolCall, recipient });
    }
  }

  // STAGE B — MARKERLESS: scan the remainder (Kobold-decoded glue forms).
  // Leftover control tokens become separators — they must never surface as
  // payload text (live: a bare <|end|> residue polluted finalText).
  const chunks = rest
    .replace(/<\|end\|>|<\|return\|>|<\|start\|>|<\|call\|>|<\|message\|>|<\|channel\|>/g, SEP)
    .replace(/<\|[^|>\n]{1,40}\|>/g, "")
    .split(SEP);
  let markerlessFound = false;
  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    if (segmentize(chunk, "unknown", segments, toolCalls)) markerlessFound = true;
  }

  const hasHarmony = canon.length > 0 || markerlessFound;
  const rawFinalText = segments
    .filter((s) => s.channel === "final" || s.channel === "unknown")
    .map((s) => s.text)
    .filter(Boolean)
    .join("\n")
    .trim();
  const finalText = rawFinalText.replace(/\[TASK STATE\][\s\S]*$/i, "").trim();
  const hasLeak = hasHarmony && !finalText;

  return { segments, finalText, hasHarmony, hasLeak, toolCalls };
}
