/* ── Phase 1d (refactor plan, session RCA 10/11): VERIFICATION LEDGER ────
 * The per-round failure/verification state transitions, moved VERBATIM from
 * run()'s toolsExecuted block as PURE functions (no control flow, no I/O):
 * the T5 semantics (a mixed round HOLDS the failure state — only a PASSING
 * verification-class command resets it), the read-only-never-clears rule,
 * and the syntax-check / import-only carve-outs that stop diagnostic probes
 * from counting as real verification.
 * run() passes a snapshot {lastRoundHadError, hadPriorFailure,
 * pendingVerification} and syncs the fields back — every other use site in
 * run() is untouched. New verification-economics rules go HERE. */
import type { ParsedToolCall } from "./toolparse";

export interface VerificationState {
  lastRoundHadError: boolean;
  hadPriorFailure: boolean;
  pendingVerification: boolean;
}

/** VERBATIM from run(): reconcile ONE finished round into the failure state.
 *  Harmony branch: a PASSING bash proves any earlier failure RESOLVED (the
 *  advisory interceptor must not re-arm on the model's next real success
 *  report — live: truthful "created and ran successfully" got intercepted →
 *  phantom polish → max-iterations burn). Read-only tools NEVER clear an
 *  active failure state. */
export function reconcileRoundOutcome(
  state: VerificationState,
  opts: {
    roundCalls: ParsedToolCall[];
    roundOutputs: string[];
    currentRoundFailed: boolean;
    harmonyFamily: boolean;
  },
): void {
  const { roundCalls, roundOutputs, currentRoundFailed, harmonyFamily } = opts;
  if (harmonyFamily) {
    const isReadOnlyRound =
      roundCalls.length > 0 &&
      roundCalls.every(
        (c) =>
          c.name === "read" ||
          c.name === "list" ||
          c.name === "walk" ||
          c.name === "grep" ||
          c.name === "glob" ||
          c.name === "explore", // ROADMAP 2.3: read-only by construction
      );

    if (currentRoundFailed) {
      state.lastRoundHadError = true;
      state.hadPriorFailure = true;
      state.pendingVerification = false;
    } else if (isReadOnlyRound && state.hadPriorFailure) {
      // Read-only tools NEVER clear an active failure state
      state.lastRoundHadError = true;
    } else {
      state.lastRoundHadError = false;
      // A PASSING bash run proves any earlier failure is RESOLVED — the
      // advisory interceptor must not re-arm on the model's next (real)
      // success report (live: truthful "created and ran successfully"
      // got intercepted → phantom polish → max-iterations burn).
      if (roundOutputs.some((o) => o.includes("exit code: 0 (success)"))) {
        state.hadPriorFailure = false;
        state.pendingVerification = false;
      }
    }
  } else {
    state.lastRoundHadError = currentRoundFailed;
    if (currentRoundFailed) {
      state.hadPriorFailure = true;
      state.pendingVerification = false; // still broken, needs fix first
    }
  }
}

/** VERBATIM from run(): did this round run a verification command that
 *  SUCCEEDED? Syntax checks (`node -c`, `py_compile`, `compileall`) and
 *  bare import probes never count — a diagnostic passing right after a RED
 *  pytest once locked finished files as "verified" while tests stayed
 *  broken. Returns the classification AND the post-transition state snapshot
 *  (branch-exact: the supervisor branch also clears lastRoundHadError, the
 *  legacy branch does not). run() flips verifiedExecutionSuccess on
 *  `success` — supervisor branch only, per the original. */
export function reconcileVerificationSuccess(
  state: VerificationState,
  opts: {
    roundCalls: ParsedToolCall[];
    roundOutputs: string[];
    supervisorGuards: boolean;
  },
): { success: boolean; cleared: VerificationState } {
  const { roundCalls, roundOutputs, supervisorGuards } = opts;
  if (supervisorGuards) {
    const isSyntaxCheck = roundCalls.some(
      (c) =>
        c.name === "bash" &&
        typeof c.args.command === "string" &&
        /\b(node\s+-c\b|python\s+-m\s+py_compile\b|compileall\b)/i.test(c.args.command),
    );
    const isImportOnly = roundCalls.some(
      (c) =>
        c.name === "bash" &&
        typeof c.args.command === "string" &&
        /python\s+-c\s+["']import\b/i.test(c.args.command),
    );
    const success =
      !isImportOnly &&
      !isSyntaxCheck &&
      roundCalls.some((c) => c.name === "bash") &&
      roundOutputs.some(
        (o) =>
          o.includes("exit code: 0 (success)") &&
          !/(===+ FAILURES ===+|\bFAILED\s*\(|\bFAILED\b|\bAssertionError\b)/.test(o),
      );
    if (success && state.pendingVerification) {
      return {
        success,
        cleared: { pendingVerification: false, hadPriorFailure: false, lastRoundHadError: false },
      };
    }
    return { success, cleared: { ...state } };
  }
  // legacy branch: classification only — no verifiedExecutionSuccess concept
  const success =
    roundCalls.some((c) => c.name === "bash") &&
    roundOutputs.some((o) => o.includes("exit code: 0 (success)"));
  if (success && state.pendingVerification) {
    return {
      success,
      cleared: { pendingVerification: false, hadPriorFailure: false, lastRoundHadError: state.lastRoundHadError },
    };
  }
  return { success, cleared: { ...state } };
}
