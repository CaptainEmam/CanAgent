/**
 * Unified Thinking Policy — single source of truth for enabling/suppressing
 * reasoning across a turn (Phase 3 consolidation).
 *
 * Replaces scattered state (`suppressThinkingRounds`, `suppressThinkingSticky`,
 * `collapseLadderArmed`, `lastBrowserActionSig`, `adaptiveCtrl`,
 * `redPhaseThinkingCtrl`) with one coherent, unit-testable controller.
 */
import type { LLMProvider } from "../providers/factory";
import type { ParsedToolCall } from "./toolparse";
import { AdaptiveThinkingController, RedPhaseThinkingController } from "./adaptive-thinking";

const ROUTINE_BROWSER_TOOLS = new Set([
  "browser_navigate",
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_scroll",
  "browser_key",
]);

const MUTATING_BROWSER_TOOLS = new Set([
  "browser_click",
  "browser_type",
  "browser_scroll",
  "browser_key",
]);

export interface AdaptiveRoundInput {
  adaptiveOn: boolean;
  executedTools: boolean;
  roundHasFailure: boolean;
  verifiedGreen: boolean;
}

export interface RedPhaseRoundInput {
  redVerify: boolean;
  verifiedGreen: boolean;
  errorFingerprint: string;
  rethinkRequested: boolean;
}

export interface PostGreenRoutineInput {
  supervisorGuards: boolean;
  inPlanMode: boolean;
  verifiedExecutionSuccess: boolean;
  roundCalls: ParsedToolCall[];
  roundOutputs: string[];
  roundHasFailure: boolean;
}

export interface GenerationCapDecision {
  injectDigestNotice: boolean;
  warnDetail: string;
}

export class ThinkingPolicy {
  private readonly adaptiveCtrl = new AdaptiveThinkingController();
  private readonly redPhaseCtrl = new RedPhaseThinkingController();
  private suppressRounds = 0;
  private suppressSticky = false;
  private collapseLadderArmed = false;
  private lastBrowserActionSig = "";

  /** Reset all per-turn state at the start of a new user turn. */
  resetForTurn(): void {
    this.adaptiveCtrl.reset();
    this.redPhaseCtrl.reset();
    this.suppressRounds = 0;
    this.suppressSticky = false;
    this.collapseLadderArmed = false;
    this.lastBrowserActionSig = "";
  }

  /** Reset per-round one-shot flags before issuing a model request. */
  startRound(): void {
    this.collapseLadderArmed = false;
  }

  /** Apply multi-round or sticky thinking suppression before calling the provider. */
  applyPreRequestSuppression(provider: LLMProvider): boolean {
    if (this.suppressSticky || this.suppressRounds > 0) {
      if (this.suppressRounds > 0) this.suppressRounds--;
      provider.suppressThinkingForNextRequest?.();
      return true;
    }
    return false;
  }

  /** Arm collapse-ladder thinking suppression + temperature nudge for the next request. */
  armCollapseLadder(provider: LLMProvider, temperature = 0.5): void {
    provider.suppressThinkingForNextRequest?.();
    provider.setTemperatureForNextRequest?.(temperature);
    this.collapseLadderArmed = true;
  }

  /** Clear multi-round/sticky suppression once a green verification or live UI E2E passes. */
  onVerificationGreen(): void {
    this.suppressRounds = 0;
    this.suppressSticky = false;
  }

  /** Grant one diagnostic thinking round (e.g. after fresh-context diagnosis or reflection). */
  grantDiagnosticRound(): void {
    this.redPhaseCtrl.grantDiagnosticRound();
  }

  /** True when the red-phase controller is currently tracking an active failure phase. */
  get inRedPhase(): boolean {
    return this.redPhaseCtrl.debugState.inRedPhase;
  }

  /** True when multi-round or sticky suppression is armed. */
  get isSuppressed(): boolean {
    return this.suppressSticky || this.suppressRounds > 0;
  }

  /** Expose compact debug snapshot for tests and telemetry. */
  get debugState(): {
    suppressRounds: number;
    suppressSticky: boolean;
    collapseLadderArmed: boolean;
    inRedPhase: boolean;
  } {
    return {
      suppressRounds: this.suppressRounds,
      suppressSticky: this.suppressSticky,
      collapseLadderArmed: this.collapseLadderArmed,
      inRedPhase: this.inRedPhase,
    };
  }

  /** Feed opt-in adaptive thinking controller (OR semantics with collapse ladder). */
  observeAdaptiveRound(provider: LLMProvider, input: AdaptiveRoundInput): boolean {
    if (!input.adaptiveOn) return false;
    const suppressNext = this.adaptiveCtrl.observeRound({
      executedTools: input.executedTools,
      roundHasFailure: input.roundHasFailure,
      verifiedGreen: input.verifiedGreen,
    });
    if (suppressNext && !this.collapseLadderArmed) {
      provider.suppressThinkingForNextRequest?.();
      return true;
    }
    return false;
  }

  /** Feed Red-Phase thinking controller (1 full diagnostic round per distinct error). */
  observeRedPhaseRound(provider: LLMProvider, input: RedPhaseRoundInput): boolean {
    const suppressRed = this.redPhaseCtrl.observeRound(input);
    if (suppressRed && !this.collapseLadderArmed) {
      provider.suppressThinkingForNextRequest?.();
      return true;
    }
    return false;
  }

  /**
   * Post-GREEN routine round check: suppress heavy thinking ONLY for clean,
   * non-repeated routine browser inspection or post-green plan updates.
   * Never suppresses on tool errors, browser WARNINGs, DOM HEALTH issues,
   * or repeated mutating browser actions.
   */
  observePostGreenRoutine(provider: LLMProvider, input: PostGreenRoutineInput): boolean {
    if (!input.supervisorGuards || input.inPlanMode || !input.verifiedExecutionSuccess) {
      this.lastBrowserActionSig = "";
      return false;
    }
    const { roundCalls, roundOutputs, roundHasFailure } = input;
    const isRoutineBrowserRound =
      roundCalls.length > 0 && roundCalls.every((c) => ROUTINE_BROWSER_TOOLS.has(c.name));
    const isRoutinePlanRound =
      roundCalls.length > 0 && roundCalls.every((c) => c.name === "plan");
    const hasDomHealthIssues = roundOutputs.some(
      (o) => typeof o === "string" && /\[DOM HEALTH\]\s*ISSUES DETECTED/i.test(o),
    );
    const hasBrowserWarning = roundOutputs.some(
      (o) => typeof o === "string" && /^\s*WARNING:/im.test(o),
    );
    const isMutatingBrowserRound =
      isRoutineBrowserRound && roundCalls.some((c) => MUTATING_BROWSER_TOOLS.has(c.name));
    const browserActionSig = isMutatingBrowserRound
      ? roundCalls.map((c) => `${c.name}:${JSON.stringify(c.args ?? {})}`).join("|")
      : "";
    const isRepeatedBrowserAction =
      isMutatingBrowserRound && browserActionSig !== "" && browserActionSig === this.lastBrowserActionSig;

    if (isMutatingBrowserRound) {
      this.lastBrowserActionSig = browserActionSig;
    } else if (!isRoutineBrowserRound) {
      this.lastBrowserActionSig = "";
    }

    if (
      (isRoutineBrowserRound || isRoutinePlanRound) &&
      !roundHasFailure &&
      !hasDomHealthIssues &&
      !hasBrowserWarning &&
      !isRepeatedBrowserAction &&
      !this.collapseLadderArmed
    ) {
      provider.suppressThinkingForNextRequest?.();
      return true;
    }
    return false;
  }

  /** Escalating thinking suppression when a non-harmony model hits finish_reason="length". */
  onGenerationCapCut(
    provider: LLMProvider,
    turnLengthCuts: number,
    lengthStreak: number,
  ): GenerationCapDecision {
    if (turnLengthCuts >= 3) {
      this.suppressSticky = true;
    } else if (turnLengthCuts === 2) {
      this.suppressRounds = 4;
    } else {
      provider.suppressThinkingForNextRequest?.();
      this.redPhaseCtrl.grantDiagnosticRound();
    }
    const warnDetail =
      turnLengthCuts >= 3
        ? ` (round ${lengthStreak}/5, cut #${turnLengthCuts} this turn) — thinking disabled until verification passes`
        : turnLengthCuts === 2
          ? ` (round ${lengthStreak}/5, cut #${turnLengthCuts} this turn) — thinking disabled for next 4 rounds`
          : ` (round ${lengthStreak}/5) — retrying with thinking disabled`;
    return {
      injectDigestNotice: turnLengthCuts >= 2,
      warnDetail,
    };
  }
}
