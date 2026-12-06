/* ═══════════════════════════════════════════════════════════════════════════
 * CanAgent — Fresh-Context Diagnostic Subagent (Deep RCA Phase 3)
 * Model-agnostic (works identically with ANY local or cloud LLMProvider):
 *
 * When the main agent loop gets stuck on the same failing test or runtime bug
 * for 3+ consecutive attempts inside a polluted 30k–50k token history, calling
 * the LLM again in that same history reinforces prior wrong hypotheses.
 *
 * This module runs ONE isolated, tool-free diagnostic call with a clean ~3k
 * token prompt containing ONLY:
 *   1) The verbatim failing test / traceback output
 *   2) The exact current code on disk for the relevant file(s)
 *   3) A concise list of already-tried failures (so it never repeats them)
 *
 * Gracefully degrades to `null` if the provider does not support `.chat()`
 * (e.g. minimal test mocks), times out, or returns empty output.
 * Author: CanAgent
 * ═══════════════════════════════════════════════════════════════════════════ */
import fs from "node:fs";
import path from "node:path";
import type { LLMProvider } from "../providers/types";
import type { ChatMessage } from "../providers/openai";

export interface FreshDiagnoseOpts {
  provider: LLMProvider;
  cwd: string;
  errorFingerprint: string;
  failureOutput: string;
  candidateFiles: string[];
  recentFailures: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}

const MAX_FAILURE_CHARS = 2800;
const MAX_SINGLE_FILE_CHARS = 3600;
const MAX_TOTAL_CODE_CHARS = 6500;
const MAX_RESULT_CHARS = 1600;
const DEFAULT_TIMEOUT_MS = 45_000;

const DIAGNOSE_SYSTEM_PROMPT =
  "You are an impartial, senior root-cause debugging specialist operating in a clean context. " +
  "You have NO tools — your sole job is to inspect the exact failing output and the exact source code on disk " +
  "and identify the true underlying bug (mathematical, logical, API/signature, state, or edge-case) that prior attempts missed.\n" +
  "Reply concisely with EXACTLY three numbered sections:\n" +
  "1. ROOT CAUSE (file:line): state the exact mechanism causing the failure — verify equations, shapes, signs, return types, and call paths line by line.\n" +
  "2. WHY PRIOR ATTEMPTS FAILED: briefly note the wrong assumption to abandon.\n" +
  "3. MINIMAL EXACT FIX: give the exact minimal code change (before → after) to apply next.";

/** Extract workspace-relative source file paths mentioned in a failure output,
 *  prioritized ahead of recently mutated files. */
export function extractReferencedFiles(failureOutput: string, candidateFiles: string[], cwd: string): string[] {
  const root = path.resolve(cwd);
  const seen = new Set<string>();
  const ordered: string[] = [];

  const pushIfValid = (raw: string) => {
    if (!raw) return;
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..")) return;
    const key = rel.toLowerCase();
    if (seen.has(key)) return;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size === 0 || st.size > 256 * 1024) return;
    } catch {
      return;
    }
    seen.add(key);
    ordered.push(abs);
  };

  // 1) Files explicitly mentioned in tracebacks (`File "..."` or `path.py:123`)
  for (const m of failureOutput.matchAll(/File\s+"([^"\r\n]+)"/g)) {
    if (!/site-packages|dist-packages|[\\/]lib[\\/]/i.test(m[1])) pushIfValid(m[1]);
  }
  for (const m of failureOutput.matchAll(/(?:^|[\s(])([A-Za-z0-9_./\\-]+\.(?:py|ts|tsx|js|jsx|mjs|cjs|go|rs)):\d+/gm)) {
    if (!/site-packages|node_modules|dist-packages/i.test(m[1])) pushIfValid(m[1]);
  }
  // 2) Recently modified workspace files (newest first)
  for (const f of [...candidateFiles].reverse()) {
    pushIfValid(f);
  }
  return ordered.slice(0, 3);
}

function readBoundedFile(abs: string, cwd: string, budget: number): string {
  try {
    const raw = fs.readFileSync(abs, "utf8");
    const rel = path.relative(path.resolve(cwd), abs).replace(/\\/g, "/");
    const lines = raw.split(/\r?\n/);
    const numbered = lines.map((l, idx) => `${String(idx + 1).padStart(4, " ")}: ${l}`).join("\n");
    if (numbered.length <= budget) {
      return `--- FILE: ${rel} (${lines.length} lines) ---\n${numbered}`;
    }
    const headBudget = Math.floor(budget * 0.65);
    const tailBudget = Math.max(200, budget - headBudget - 80);
    return (
      `--- FILE: ${rel} (${lines.length} lines, clipped) ---\n` +
      numbered.slice(0, headBudget) +
      `\n…(middle omitted)…\n` +
      numbered.slice(-tailBudget)
    );
  } catch {
    return "";
  }
}

function clipFailure(raw: string): string {
  const s = String(raw || "").trim();
  if (s.length <= MAX_FAILURE_CHARS) return s;
  const head = Math.floor(MAX_FAILURE_CHARS * 0.45);
  const tail = MAX_FAILURE_CHARS - head - 40;
  return `${s.slice(0, head)}\n…(middle clipped)…\n${s.slice(-tail)}`;
}

/** Run ONE isolated, clean-context diagnostic pass via `provider.chat()`.
 *  Returns formatted protocol block string, or `null` on unsupported provider /
 *  timeout / error / empty output. */
export async function runFreshContextDiagnosis(opts: FreshDiagnoseOpts): Promise<string | null> {
  const { provider, cwd, errorFingerprint, failureOutput, candidateFiles, recentFailures, signal } = opts;
  if (!provider || typeof provider.chat !== "function") return null;
  if (!failureOutput || !failureOutput.trim()) return null;

  const files = extractReferencedFiles(failureOutput, candidateFiles, cwd);
  const codeBlocks: string[] = [];
  let remaining = MAX_TOTAL_CODE_CHARS;
  for (const f of files) {
    if (remaining < 400) break;
    const block = readBoundedFile(f, cwd, Math.min(MAX_SINGLE_FILE_CHARS, remaining));
    if (block) {
      codeBlocks.push(block);
      remaining -= block.length;
    }
  }
  if (!codeBlocks.length) return null;

  const priorSection = recentFailures.length
    ? `\n\nPRIOR FAILED ATTEMPTS / ERRORS (do NOT repeat these):\n- ${recentFailures.slice(0, 5).join("\n- ")}`
    : "";

  const userPrompt =
    `ACTIVE FAILURE FINGERPRINT: ${errorFingerprint || "(unspecified)"}\n\n` +
    `FAILING OUTPUT:\n${clipFailure(failureOutput)}` +
    priorSection +
    `\n\nCURRENT SOURCE CODE ON DISK:\n${codeBlocks.join("\n\n")}`;

  const messages: ChatMessage[] = [
    { role: "system", content: DIAGNOSE_SYSTEM_PROMPT },
    { role: "user", content: userPrompt },
  ];

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const ac = new AbortController();
  const onOuterAbort = () => ac.abort();
  signal?.addEventListener("abort", onOuterAbort, { once: true });
  let timer: NodeJS.Timeout | undefined;

  try {
    // Ensure thinking is NOT suppressed for the isolated diagnostic pass
    provider.resetOneShots?.();
    const race = Promise.race([
      provider.chat(messages, ac.signal),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          ac.abort();
          resolve(null);
        }, timeoutMs);
      }),
    ]);
    const choice = await race;
    if (!choice || typeof choice.content !== "string") return null;
    const body = choice.content.trim();
    if (body.length < 30) return null;
    const clipped = body.length > MAX_RESULT_CHARS ? body.slice(0, MAX_RESULT_CHARS - 1) + "…" : body;
    return (
      "[system harness notice: automated guard, NOT user text] [fresh-context diagnosis]\n" +
      "An isolated clean-context diagnostic review inspected the failing output and current files on disk:\n" +
      clipped +
      "\nApply the exact minimal fix above with `edit`, then re-run verification."
    );
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}
