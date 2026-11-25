/* ── Phase 1c (refactor plan, session RCA 10/11): ROUND-GUARDS OWNER ─────
 * One owner for the round-scoped guard state that run() used to scatter
 * across locals: the failure-streak guard, the duplicate-message streak,
 * the churn breaker, the R5 freeze sets, and the R7 red→green budget
 * ledger. Guard UNITS stay in agent/guards.ts (self-contained, unit-tested);
 * THIS class owns their per-turn lifecycle and the state that INTERACTS
 * (freeze ↔ churn redirects ↔ budget grants) — the emergent-behavior seam
 * the 10/11 session died on. Agent.ts wires the observations; this class
 * owns the transitions. Zero logic changes — every threshold and clamp is
 * the live-proven original. */
import { ChurnBreaker, DupStreakGuard, ReadSpiralGuard, RoundFailureGuard } from "./guards";

export interface GreenGrant {
  /** the RAW grant (what the ui warn prints — kept for behavior parity) */
  granted: number;
  /** what actually landed on the budget after the +50% clamp (0 when capped) */
  applied: number;
}

export class RoundGuards {
  readonly roundFailure = new RoundFailureGuard();
  readonly dupStreak = new DupStreakGuard();
  readonly churn = new ChurnBreaker();
  readonly readSpiral = new ReadSpiralGuard();
  /** files that ate one 6-fail churn redirect and are one redirect away
   *  from a hard freeze (R5) */
  readonly freezePending = new Set<string>();
  /** files frozen after a SECOND 6-fail churn redirect — incremental edit is
   *  hard-blocked until a green verification lifts the freeze (R5); a FULL
   *  rewrite via write stays open as the prescribed escape (deep dive
   *  2026-11-15: the old write-block made the escape itself unreachable) */
  readonly frozenFiles = new Set<string>();
  /** R7: adaptive budget — armed by any failing verification-class command,
   *  spent once by the next green run, clamped at +50% of the base budget */
  private budgetBonusValue = 0;
  private redArmed = false;

  /** Per-turn lifecycle: these were fresh instances per run() when they were
   *  run()-locals — reset() preserves that contract. */
  reset(): void {
    this.roundFailure.reset();
    this.dupStreak.reset();
    this.churn.reset();
    this.readSpiral.reset();
    this.freezePending.clear();
    this.frozenFiles.clear();
    this.budgetBonusValue = 0;
    this.redArmed = false;
  }

  /** R7: any failing verification-class command this round arms the grant. */
  armRed(): void {
    this.redArmed = true;
  }

  /** Effective iteration budget = configured base + adaptive bonus. */
  budget(baseMaxIterations: number): number {
    return baseMaxIterations + this.budgetBonusValue;
  }

  /** R7: a green verification spends the armed grant — once per arming,
   *  hard-capped at +50% of the configured budget. Returns BOTH the raw
   *  grant (warn text, behavior parity) and the applied delta (0 at cap). */
  greenGrant(baseMaxIterations: number): GreenGrant {
    if (!this.redArmed) return { granted: 0, applied: 0 };
    this.redArmed = false;
    const granted = Math.max(4, Math.ceil(baseMaxIterations * 0.2));
    const before = this.budgetBonusValue;
    this.budgetBonusValue = Math.min(before + granted, Math.ceil(baseMaxIterations * 0.5));
    return { granted, applied: this.budgetBonusValue - before };
  }

  /** R5: a green verification proves the current state — lift all freezes. */
  liftFreezes(): void {
    this.frozenFiles.clear();
  }

  /** R5: churn-redirect transition — the FIRST redirect on a file arms the
   *  freeze, the SECOND hard-freezes it. Returns what happened (run() emits
   *  the matching ui warn). */
  churnRedirect(file: string): "freeze" | "arm" {
    if (this.freezePending.has(file)) {
      this.freezePending.delete(file);
      this.frozenFiles.add(file);
      return "freeze";
    }
    this.freezePending.add(file);
    return "arm";
  }
}
