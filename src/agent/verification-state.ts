/* Unified per-turn VerificationState controller (Batch 4 — single source of truth).
 * Consolidates previously scattered verification, post-observation unlock,
 * phantom-polish lock, reviewer-issue, failed-test tracking, and duplicate-success
 * signature ledgers into ONE cohesive, unit-testable state machine with explicit
 * transitions (zero behavioral drift from existing agent guards). */
"use strict";

export type WriteLockDecision = "allow" | "unlocked" | "locked" | "hard-stop";

export class TurnVerificationState {
  /** Files already written AND verified by a passing test/check run this turn. */
  readonly verifiedFiles = new Set<string>();
  /** True once the model observes live UI/DOM/logs AFTER files became verified green. */
  liveObservedAfterGreen = false;
  /** Strictly bounded (1/turn) re-open budget after live observation. */
  verifiedUnlockBudget = 1;
  /** Per-turn test/script files whose latest execution FAILED. */
  readonly failedTestFilesTurn = new Set<string>();
  /** True while an isolated Reviewer has flagged unresolved ISSUES FOUND. */
  reviewerIssueOpen = false;
  /** Count of blocked phantom-polish rewrite attempts this turn (hard-stop at 3). */
  phantomPolishBlocks = 0;
  /** True once the supervisor halts a turn after 3 phantom-polish blocks. */
  phantomStop = false;
  /** Turn-level redundant-call ledger: callSignature → successful run count. */
  readonly successSig = new Map<string, number>();

  /** Reset all turn-scoped verification state cleanly at the start of Agent.run(). */
  resetTurn(): void {
    this.verifiedFiles.clear();
    this.liveObservedAfterGreen = false;
    this.verifiedUnlockBudget = 1;
    this.failedTestFilesTurn.clear();
    this.reviewerIssueOpen = false;
    this.phantomPolishBlocks = 0;
    this.phantomStop = false;
    this.successSig.clear();
  }

  /** Record live UI/DOM/log inspection after files have gone green. */
  noteLiveObservation(): void {
    if (this.verifiedFiles.size > 0) {
      this.liveObservedAfterGreen = true;
    }
  }

  /** Evaluate whether a `write`/`edit` on `normPath` is allowed, bounded-unlocked,
   *  locked (phantom work), or triggers the 3rd-strike supervisor hard stop. */
  evaluateWriteLock(normPath: string, lastRoundFailed: boolean): WriteLockDecision {
    if (!this.verifiedFiles.has(normPath) || lastRoundFailed) {
      return "allow";
    }
    if (this.liveObservedAfterGreen && this.verifiedUnlockBudget > 0) {
      this.verifiedUnlockBudget--;
      this.liveObservedAfterGreen = false;
      this.verifiedFiles.delete(normPath);
      this.phantomPolishBlocks = 0;
      return "unlocked";
    }
    this.phantomPolishBlocks++;
    if (this.phantomPolishBlocks >= 3) {
      this.phantomStop = true;
      return "hard-stop";
    }
    return "locked";
  }

  /** A failing round clears the phantom-polish lock so error-driven fixes proceed. */
  onFailureRound(): void {
    this.verifiedFiles.clear();
  }

  /** Reviewer flagged ISSUES FOUND: unlock verified files and hold completion banner. */
  onReviewerIssuesFound(): void {
    this.verifiedFiles.clear();
    this.phantomPolishBlocks = 0;
    this.reviewerIssueOpen = true;
  }

  /** Reviewer passed: clear open reviewer issue flag. */
  onReviewerPass(): void {
    this.reviewerIssueOpen = false;
  }

  /** True when neither a Reviewer issue nor any per-file test failure remains open. */
  isCleanForCompletion(): boolean {
    return !this.reviewerIssueOpen && this.failedTestFilesTurn.size === 0;
  }
}
