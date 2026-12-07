/* ── TOKEN ESTIMATOR (ROADMAP 0.4) — script-aware, deterministic, fast ──
 *
 *  The old budget counted CHARS at a flat 1.8 chars/token — live-proven ~2.4×
 *  off for English code (real llama.cpp: ~4.4 chars/token) while Arabic runs
 *  denser (~1.8-2.5 chars/token). One flat ratio CANNOT serve both: English
 *  sessions got budgets ~2× too small (compaction fired too early), Arabic
 *  sessions got budgets ~2× too big (400 context-exceed killed near-done
 *  tasks). This estimator classifies character RUNS by script:
 *
 *    latin/code  ≈ 4.0 chars/token   (measured live: 2940 tokens / 13KB)
 *    arabic      ≈ 1.8 chars/token   (conservative — overestimates a bit)
 *    cjk/kana    ≈ 1.5 chars/token
 *    whitespace  ≈ 6.0 chars/token   (spaces ride along with word tokens)
 *    symbols/punct ≈ 3.0 chars/token (braces/quotes are token-hungry)
 *
 *  Deliberately NOT a real tokenizer: fitToBudget runs EVERY round on
 *  potentially megabytes of history — a tiktoken port would cost more CPU
 *  than the request itself. The ratios above err on the HIGH side (better a
 *  slightly early compaction than a 400 mid-task). ── */

/** Estimated token count for one message content string. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let latin = 0, arabic = 0, cjk = 0, space = 0, other = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c === 0x5f || c === 0x24) latin++;
    else if (c >= 0x0600 && c <= 0x06ff) arabic++;
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3040 && c <= 0x30ff) || (c >= 0xac00 && c <= 0xd7af)) cjk++;
    else if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) space++;
    else other++;
  }
  return Math.ceil(latin / 4 + arabic / 1.8 + cjk / 1.5 + space / 6 + other / 3);
}

/** Estimated tokens for a message list, +~4 tokens/message wire overhead
 *  (role framing, delimiters) plus native `toolCalls` payloads when present.
 *  This is what a budget check compares. */
export function estimateMessagesTokens(
  msgs: ReadonlyArray<{ content: string; toolCalls?: unknown[] }>,
): number {
  let total = 0;
  for (const m of msgs) {
    total += estimateTokens(m.content) + 4;
    if (m.toolCalls && m.toolCalls.length > 0) {
      total += estimateTokens(JSON.stringify(m.toolCalls));
    }
  }
  return total;
}
