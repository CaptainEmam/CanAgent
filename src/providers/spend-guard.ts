/* Opt-in server-side token & USD spend guard for OpenAI-compatible providers.
 * Default behavior when `cfg.budget` is absent or caps are null/0: ZERO overhead,
 * ZERO limits (local models on localhost/LAN stay completely unaffected).
 * When configured (`maxSessionTokens` and/or `maxSessionUsd`), enforces a HARD
 * stop BEFORE issuing the next provider HTTP call so runaway cloud spend is
 * structurally impossible. */
"use strict";
import type { BudgetConfig } from "../config";
import type { UsageStats } from "./openai";

export class BudgetExceededError extends Error {
  readonly code = "BUDGET_EXCEEDED";
  constructor(
    message: string,
    public readonly tokensTotal: number,
    public readonly estimatedUsd: number,
  ) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

/** Reference pricing ($ per 1M tokens: [input, output]) for common cloud families.
 *  Custom/enterprise deployments can override exact rates via cfg.budget.inputUsdPerMillion / outputUsdPerMillion. */
const CLOUD_RATE_TABLE: Array<[RegExp, number, number]> = [
  [/gpt-4o-mini/i, 0.15, 0.6],
  [/gpt-4o/i, 2.5, 10.0],
  [/gpt-5|o3(?!-mini)|o1(?!-mini)/i, 10.0, 40.0],
  [/o3-mini|o1-mini|o4-mini/i, 1.1, 4.4],
  [/claude-3\.5-haiku|claude-haiku/i, 0.8, 4.0],
  [/claude-(?:3\.5|3\.7|4)-sonnet|claude-sonnet/i, 3.0, 15.0],
  [/claude-.*opus/i, 15.0, 75.0],
  [/gemini-.*flash/i, 0.15, 0.6],
  [/gemini-.*pro/i, 1.25, 10.0],
  [/deepseek-r1|deepseek-reasoner/i, 0.55, 2.19],
  [/deepseek/i, 0.27, 1.1],
  [/qwen/i, 0.4, 1.2],
  [/minimax/i, 0.5, 2.0],
];

const DEFAULT_CLOUD_RATE: [number, number] = [1.0, 3.0];

export function isLocalEndpoint(baseURL: string): boolean {
  try {
    const u = new URL(baseURL);
    const h = u.hostname.toLowerCase();
    return (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "::1" ||
      h === "[::1]" ||
      h === "0.0.0.0" ||
      /^192\.168\./.test(h) ||
      /^10\./.test(h) ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(h)
    );
  } catch {
    return false;
  }
}

export function resolveRatesPerMillion(
  model: string,
  baseURL: string,
  budget?: BudgetConfig,
): [number, number] {
  if (
    typeof budget?.inputUsdPerMillion === "number" &&
    typeof budget?.outputUsdPerMillion === "number" &&
    Number.isFinite(budget.inputUsdPerMillion) &&
    Number.isFinite(budget.outputUsdPerMillion)
  ) {
    return [Math.max(0, budget.inputUsdPerMillion), Math.max(0, budget.outputUsdPerMillion)];
  }
  if (isLocalEndpoint(baseURL)) return [0, 0];
  for (const [re, inp, out] of CLOUD_RATE_TABLE) {
    if (re.test(model)) return [inp, out];
  }
  return DEFAULT_CLOUD_RATE;
}

export function estimateSessionUsd(
  usage: UsageStats,
  model: string,
  baseURL: string,
  budget?: BudgetConfig,
): number {
  const [inRate, outRate] = resolveRatesPerMillion(model, baseURL, budget);
  if (inRate === 0 && outRate === 0) return 0;
  const cachedIn = Math.min(Math.max(0, usage.cachedTokensIn || 0), Math.max(0, usage.tokensIn || 0));
  const uncachedIn = Math.max(0, (usage.tokensIn || 0) - cachedIn);
  // Cached prompt reads typically cost 10%–25% of base input price (0.1× on Anthropic/Gemini, ~0.25× average)
  const cacheMultiplier = /anthropic|googleapis|deepseek/i.test(baseURL) ? 0.1 : 0.25;
  const usd =
    (uncachedIn / 1_000_000) * inRate +
    (cachedIn / 1_000_000) * inRate * cacheMultiplier +
    ((usage.tokensOut || 0) / 1_000_000) * outRate;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export interface BudgetStatus {
  tokensTotal: number;
  estimatedUsd: number;
  maxSessionTokens: number | null;
  maxSessionUsd: number | null;
  tokenRatio: number | null;
  usdRatio: number | null;
  warn: boolean;
  exceeded: boolean;
  reason: string | null;
}

export function evaluateBudget(
  usage: UsageStats,
  model: string,
  baseURL: string,
  budget?: BudgetConfig,
): BudgetStatus {
  const tokensTotal = (usage.tokensIn || 0) + (usage.tokensOut || 0);
  const estimatedUsd = estimateSessionUsd(usage, model, baseURL, budget);
  const maxSessionTokens =
    typeof budget?.maxSessionTokens === "number" && budget.maxSessionTokens > 0 ? budget.maxSessionTokens : null;
  const maxSessionUsd =
    typeof budget?.maxSessionUsd === "number" && budget.maxSessionUsd > 0 ? budget.maxSessionUsd : null;
  const warnRatio =
    typeof budget?.warnRatio === "number" && budget.warnRatio > 0 && budget.warnRatio < 1 ? budget.warnRatio : 0.8;

  const tokenRatio = maxSessionTokens ? tokensTotal / maxSessionTokens : null;
  const usdRatio = maxSessionUsd ? estimatedUsd / maxSessionUsd : null;

  let exceeded = false;
  let reason: string | null = null;
  if (maxSessionTokens !== null && tokensTotal >= maxSessionTokens) {
    exceeded = true;
    reason = `Session token budget reached (${tokensTotal.toLocaleString()} / ${maxSessionTokens.toLocaleString()} tokens). Raise cfg.budget.maxSessionTokens or start a new session.`;
  } else if (maxSessionUsd !== null && estimatedUsd >= maxSessionUsd) {
    exceeded = true;
    reason = `Session spend budget reached ($${estimatedUsd.toFixed(4)} / $${maxSessionUsd.toFixed(4)} USD). Raise cfg.budget.maxSessionUsd or start a new session.`;
  }

  const warn =
    !exceeded &&
    ((tokenRatio !== null && tokenRatio >= warnRatio) || (usdRatio !== null && usdRatio >= warnRatio));

  return {
    tokensTotal,
    estimatedUsd,
    maxSessionTokens,
    maxSessionUsd,
    tokenRatio,
    usdRatio,
    warn,
    exceeded,
    reason,
  };
}

/** Hard server-side pre-flight check invoked right before issuing a provider request. */
export function assertWithinBudget(
  usage: UsageStats,
  model: string,
  baseURL: string,
  budget?: BudgetConfig,
): BudgetStatus {
  const st = evaluateBudget(usage, model, baseURL, budget);
  if (st.exceeded) {
    throw new BudgetExceededError(st.reason || "Session budget exceeded.", st.tokensTotal, st.estimatedUsd);
  }
  return st;
}
