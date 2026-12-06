/* ═══════════════════════════════════════════════════════════════════════════
 * CanAgent — Explicit Agent Lifecycle Phase FSM (Deep RCA Phase 3)
 * Pure, zero-dependency, model-agnostic finite state machine coordinating:
 *   PLAN → BUILD → VERIFY → DIAGNOSE → LIVE_VERIFY → READY_TO_DELIVER
 *
 * Solves two systemic issues proved in live E2E benchmarks:
 *   1) Post-Verification "Can't Stop" Victory-Lap Loops: once unit tests +
 *      static checks + live UI E2E (when applicable) are ALL satisfied with
 *      zero subsequent code edits, transitions cleanly to READY_TO_DELIVER,
 *      emits a one-shot delivery signal after 2 redundant post-green tool
 *      rounds, and cleanly caps runaway post-delivery churn at 5 rounds
 *      (completing honestly instead of burning 28+ rounds to max-iterations).
 *   2) Deep Debugging Stagnation: tracks consecutive same-error failures and
 *      signals when to launch an isolated Fresh-Context Diagnostic Subagent
 *      (bounded at ≤2 per turn, ≤1 per distinct error fingerprint).
 * Author: CanAgent
 * ═══════════════════════════════════════════════════════════════════════════ */

export type AgentPhase =
  | "PLAN"
  | "BUILD"
  | "VERIFY"
  | "DIAGNOSE"
  | "LIVE_VERIFY"
  | "READY_TO_DELIVER";

export interface PhaseRoundFacts {
  /** Number of real non-blocked file mutations (`write`/`edit`) this round. */
  touchedCount: number;
  /** Whether a verification/test command ran this round. */
  ranVerify: boolean;
  /** Whether verification passed cleanly this round. */
  verifiedGreen: boolean;
  /** Whether a verification/test command failed this round. */
  redVerify: boolean;
  /** Canonical error fingerprint when failing (empty if none). */
  errorFingerprint: string;
  /** Whether any project files have been written/edited this turn. */
  hasMutatedFiles: boolean;
  /** Whether tests/execution have passed at least once with 0 edits since. */
  isCleanGreenOnDisk: boolean;
  /** Whether any test file remains actively failing this turn. */
  hasOpenFailedTests: boolean;
  /** Whether this turn has a detected UI surface (`desktop-gui` / `web-ui`). */
  hasUiSurface: boolean;
  /** Whether Tier-2 live UI E2E verification is satisfied (or not required). */
  uiSatisfied: boolean;
  /** Whether a one-shot Reviewer audit is still pending (sequential/parallel modes). */
  reviewPending: boolean;
  /** Whether this round performed a legitimate wrap-up action (closing GUI app,
   *  running review, or deleting throwaway scratch files). */
  isWrapUpAction: boolean;
  /** Whether a file was just frozen by ChurnBreaker (2× churn redirect). */
  fileFrozenThisRound: boolean;
}

export interface PhaseTransitionVerdict {
  phase: AgentPhase;
  prevPhase: AgentPhase;
  /** Signal to launch an isolated Fresh-Context Diagnostic Subagent now. */
  triggerFreshDiagnose: boolean;
  /** Signal to inject a one-shot READY_TO_DELIVER conclusion directive. */
  nudgeDeliver: boolean;
  /** Signal to conclude cleanly as `completed` after bounded redundant
   *  post-delivery tool rounds (prevents infinite post-green plan/pytest loops). */
  forceCompleteReady: boolean;
  /** Consecutive redundant tool rounds spent while already READY_TO_DELIVER. */
  postReadyToolRounds: number;
  /** Consecutive failing rounds on the current error fingerprint. */
  sameErrorStreak: number;
}

export const POST_READY_NUDGE_AT = 2;
export const POST_READY_CAP_AT = 5;
export const FRESH_DIAGNOSE_STREAK_AT = 3;
export const FRESH_DIAGNOSE_MAX_PER_TURN = 2;

export const READY_TO_DELIVER_FEEDBACK =
  "[system harness notice: automated guard, NOT user text] [goal satisfied — deliver now] " +
  "ALL tests and live verification checks have ALREADY PASSED and NO code has changed since the passing run. " +
  "Do NOT re-run pytest, do NOT call `plan` again, and do NOT re-launch the app. " +
  "Stop calling tools and deliver your clear, concise final summary to the user NOW.";

export class AgentPhaseFSM {
  private phase: AgentPhase = "PLAN";
  private lastErrorFp = "";
  private sameErrorStreak = 0;
  private freshDiagnoseCount = 0;
  private readonly freshDiagnosed = new Set<string>();
  private postReadyToolRounds = 0;
  private deliverNudgeSent = false;

  reset(): void {
    this.phase = "PLAN";
    this.lastErrorFp = "";
    this.sameErrorStreak = 0;
    this.freshDiagnoseCount = 0;
    this.freshDiagnosed.clear();
    this.postReadyToolRounds = 0;
    this.deliverNudgeSent = false;
  }

  get currentPhase(): AgentPhase {
    return this.phase;
  }

  get debugState() {
    return {
      phase: this.phase,
      lastErrorFp: this.lastErrorFp,
      sameErrorStreak: this.sameErrorStreak,
      freshDiagnoseCount: this.freshDiagnoseCount,
      postReadyToolRounds: this.postReadyToolRounds,
      deliverNudgeSent: this.deliverNudgeSent,
    };
  }

  /** Advance the phase state machine for one completed tool round. */
  observeRound(facts: PhaseRoundFacts): PhaseTransitionVerdict {
    const prevPhase = this.phase;
    let triggerFreshDiagnose = false;
    let nudgeDeliver = false;
    let forceCompleteReady = false;

    const readyNow =
      facts.hasMutatedFiles &&
      facts.isCleanGreenOnDisk &&
      !facts.hasOpenFailedTests &&
      (!facts.hasUiSurface || facts.uiSatisfied) &&
      !facts.reviewPending &&
      facts.touchedCount === 0 &&
      !facts.redVerify;

    // 1) Any fresh file mutation resets post-ready counter & returns to BUILD
    if (facts.touchedCount > 0) {
      this.postReadyToolRounds = 0;
      this.deliverNudgeSent = false;
      this.phase = facts.hasOpenFailedTests ? "DIAGNOSE" : "BUILD";
      if (facts.fileFrozenThisRound) {
        triggerFreshDiagnose = this.tryArmFreshDiagnose(this.lastErrorFp || "__churn_freeze__");
      }
      return {
        phase: this.phase,
        prevPhase,
        triggerFreshDiagnose,
        nudgeDeliver: false,
        forceCompleteReady: false,
        postReadyToolRounds: this.postReadyToolRounds,
        sameErrorStreak: this.sameErrorStreak,
      };
    }

    // 2) Active test/verification failure → DIAGNOSE
    if (facts.redVerify) {
      this.postReadyToolRounds = 0;
      this.deliverNudgeSent = false;
      this.phase = "DIAGNOSE";
      const fp = String(facts.errorFingerprint || "").trim().toLowerCase() || "__generic_red__";
      if (fp === this.lastErrorFp) {
        this.sameErrorStreak++;
      } else {
        this.lastErrorFp = fp;
        this.sameErrorStreak = 1;
      }
      if (facts.hasMutatedFiles && this.sameErrorStreak >= FRESH_DIAGNOSE_STREAK_AT) {
        triggerFreshDiagnose = this.tryArmFreshDiagnose(fp);
      }
      return {
        phase: this.phase,
        prevPhase,
        triggerFreshDiagnose,
        nudgeDeliver: false,
        forceCompleteReady: false,
        postReadyToolRounds: this.postReadyToolRounds,
        sameErrorStreak: this.sameErrorStreak,
      };
    }

    // 3) All verification & delivery gates satisfied → READY_TO_DELIVER
    if (readyNow) {
      this.lastErrorFp = "";
      this.sameErrorStreak = 0;
      if (prevPhase !== "READY_TO_DELIVER") {
        // First transition into READY_TO_DELIVER (e.g. the passing pytest or live UI E2E round itself)
        this.phase = "READY_TO_DELIVER";
        this.postReadyToolRounds = 0;
      } else if (!facts.isWrapUpAction) {
        // Already READY_TO_DELIVER in a prior round, yet the model kept calling redundant tools
        this.postReadyToolRounds++;
        if (this.postReadyToolRounds >= POST_READY_CAP_AT) {
          forceCompleteReady = true;
        } else if (this.postReadyToolRounds >= POST_READY_NUDGE_AT && !this.deliverNudgeSent) {
          this.deliverNudgeSent = true;
          nudgeDeliver = true;
        }
      }
      return {
        phase: this.phase,
        prevPhase,
        triggerFreshDiagnose: false,
        nudgeDeliver,
        forceCompleteReady,
        postReadyToolRounds: this.postReadyToolRounds,
        sameErrorStreak: this.sameErrorStreak,
      };
    }

    // 4) Unit tests green, waiting on live UI E2E verification → LIVE_VERIFY
    if (
      facts.hasMutatedFiles &&
      facts.isCleanGreenOnDisk &&
      !facts.hasOpenFailedTests &&
      facts.hasUiSurface &&
      !facts.uiSatisfied
    ) {
      this.lastErrorFp = "";
      this.sameErrorStreak = 0;
      this.postReadyToolRounds = 0;
      this.deliverNudgeSent = false;
      this.phase = "LIVE_VERIFY";
      return {
        phase: this.phase,
        prevPhase,
        triggerFreshDiagnose: false,
        nudgeDeliver: false,
        forceCompleteReady: false,
        postReadyToolRounds: 0,
        sameErrorStreak: 0,
      };
    }

    // 5) Verification round (passing or clean) without full ready state yet
    if (facts.ranVerify && !facts.redVerify) {
      this.phase = "VERIFY";
      this.sameErrorStreak = 0;
      this.lastErrorFp = "";
    } else if (facts.hasOpenFailedTests) {
      this.phase = "DIAGNOSE";
    } else if (facts.hasMutatedFiles) {
      this.phase = "BUILD";
    } else {
      this.phase = "PLAN";
    }

    return {
      phase: this.phase,
      prevPhase,
      triggerFreshDiagnose: false,
      nudgeDeliver: false,
      forceCompleteReady: false,
      postReadyToolRounds: this.postReadyToolRounds,
      sameErrorStreak: this.sameErrorStreak,
    };
  }

  private tryArmFreshDiagnose(fp: string): boolean {
    if (this.freshDiagnoseCount >= FRESH_DIAGNOSE_MAX_PER_TURN) return false;
    const key = String(fp || "__generic__").trim().toLowerCase();
    if (this.freshDiagnosed.has(key)) return false;
    this.freshDiagnosed.add(key);
    this.freshDiagnoseCount++;
    return true;
  }
}
