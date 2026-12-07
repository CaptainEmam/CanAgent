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
import { exitOk, PYTHON_LOCAL_HTTP_RE, TEST_CMD_RE, verificationOutputOk } from "./evidence"; // Phase 2: the ONE success stamp

/** Throwaway debug/probe scaffold filenames (`_debug.py`, `_diag.py`, `_tmp.js`, etc.).
 *  Shared across verification-ledger (never clears red tests or counts as verification)
 *  and agent.ts (never pollutes Task Plan or multi-file Reviewer scope). */
export const THROWAWAY_SCAFFOLD_RE =
  /(?:^|[\\/])_(?:debug|diag|tmp|temp|check|probe|gen|scratch|verify_tmp)[^\\/]*\.(?:py|js|cjs|mjs|ts|sh|bat|cmd)$/i;

/** Bash command running ONLY a throwaway diagnostic script (e.g. `python _debug.py`,
 *  `python tests/_diag.py`, `node _tmp.js`) without a real test runner: exit 0 only
 *  means the debug script printed without crashing, NOT that failing tests passed
 *  (Session 88 deep RCA P0-2). */
export function isThrowawayScriptProbe(c: ParsedToolCall): boolean {
  if (c.name !== "bash" || typeof c.args.command !== "string") return false;
  const cmd = c.args.command.trim();
  if (!cmd || TEST_CMD_RE.test(cmd) || PYTHON_LOCAL_HTTP_RE.test(cmd)) return false;
  const m = /(?:^|(?:&&|\|\||[;&])\s*)(?:cd\s+[^&|;]+&&\s*)?(?:python(?:3(?:\.\d+)?)?|py|node|tsx)\s+["']?([^\s"'&|;]+)["']?/i.exec(cmd);
  if (!m) return false;
  return THROWAWAY_SCAFFOLD_RE.test(m[1]);
}

export interface VerificationState {
  lastRoundHadError: boolean;
  hadPriorFailure: boolean;
  pendingVerification: boolean;
}

/** Inline `python -c "..."` (or `pyrun`) WITHOUT any `assert` is a read-only
 *  diagnostic print probe: exit 0 only means `print()` ran, NOT that a prior
 *  red test failure was resolved (RCA 23/11). */
function isInlinePrintProbe(c: ParsedToolCall): boolean {
  if (c.name === "pyrun") {
    const code = typeof c.args.code === "string" ? c.args.code : "";
    return !/\bassert\b/.test(code);
  }
  if (c.name === "bash" && typeof c.args.command === "string") {
    const cmd = c.args.command;
    if (PYTHON_LOCAL_HTTP_RE.test(cmd)) return false;
    return /\bpython(?:3)?\s+-c\s+/i.test(cmd) && !/\bassert\b/.test(cmd);
  }
  return false;
}

function isDiagnosticProbeOnly(roundCalls: ParsedToolCall[]): boolean {
  return (
    roundCalls.length > 0 &&
    roundCalls.every(
      (c) =>
        isInlinePrintProbe(c) ||
        isThrowawayScriptProbe(c) ||
        c.name === "read" ||
        c.name === "ast_read" ||
        c.name === "diagnostics" ||
        c.name === "find_symbol" ||
        c.name === "find_references" ||
        c.name === "grep" ||
        c.name === "glob" ||
        c.name === "list",
    )
  );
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
  },
): void {
  const { roundCalls, roundOutputs, currentRoundFailed } = opts;
  // UNIFIED (live 10/11 session RCA): the legacy branch (qwen/gemma — every
  // non-harmony model) previously NEVER cleared the failure state on a
  // passing round, so after any failure the challenge machinery saw
  // activeFailure=true FOREVER while the model only ran verifications —
  // every honest completion report got challenged back in an endless
  // report↔challenge ping-pong (the daily-tasks session: 5 identical
  // reports, each green-verified, each challenged). The branches now share
  // one semantics: a PASSING bash proves resolution, read-only holds.
  const isReadOnlyRound =
    roundCalls.length > 0 &&
    roundCalls.every(
      (c) =>
        c.name === "read" ||
        c.name === "ast_read" ||
        c.name === "diagnostics" ||
        c.name === "find_symbol" ||
        c.name === "find_references" ||
        c.name === "snap_diff" ||
        c.name === "plan" ||
        c.name === "list" ||
        c.name === "walk" ||
        c.name === "grep" ||
        c.name === "glob" ||
        c.name === "explore" || // ROADMAP 2.3: read-only by construction
        c.name === "review" ||
        c.name === "computer_tree" ||
        c.name === "computer_screenshot" ||
        (c.name === "computer_window" && c.args?.action === "log") ||
        c.name === "browser_snapshot" ||
        c.name === "browser_screenshot" ||
        c.name === "browser_assert",
    );

  const isDiagnosticProbeRound = isDiagnosticProbeOnly(roundCalls);

  if (currentRoundFailed) {
    state.lastRoundHadError = true;
    state.hadPriorFailure = true;
    state.pendingVerification = false;
  } else if (isReadOnlyRound && state.hadPriorFailure) {
    // Read-only tools NEVER clear an active failure state
    state.lastRoundHadError = true;
  } else {
    state.lastRoundHadError = false;
    // A PASSING bash run (other than an assertion-free inline print probe)
    // proves any earlier failure is RESOLVED — the advisory interceptor must
    // not re-arm on the model's next (real) success report.
    if (roundOutputs.some(exitOk) && !isDiagnosticProbeRound) {
      state.hadPriorFailure = false;
      state.pendingVerification = false;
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
        !PYTHON_LOCAL_HTTP_RE.test(c.args.command) &&
        /python\s+-c\s+["']import\b/i.test(c.args.command),
    );
    const hasExecCall = roundCalls.some((c) => c.name === "bash" || c.name === "run_tests");
    const success =
      !isImportOnly &&
      !isSyntaxCheck &&
      !isDiagnosticProbeOnly(roundCalls) &&
      hasExecCall &&
      roundOutputs.some((o) => !o.startsWith("NO TEST FRAMEWORK DETECTED") && verificationOutputOk(o));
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
    !isDiagnosticProbeOnly(roundCalls) &&
    roundCalls.some((c) => c.name === "bash" || c.name === "run_tests") &&
    roundOutputs.some(exitOk);
  if (success && state.pendingVerification) {
    return {
      success,
      cleared: { pendingVerification: false, hadPriorFailure: false, lastRoundHadError: state.lastRoundHadError },
    };
  }
  return { success, cleared: { ...state } };
}
