/* ── ADAPTIVE THINKING (المقترح أ — معتمد خلف config flag، phase 1: predicate
 *    فقط — غير متشابك في الـ agent) ──────────────────────────────────────────
 *
 * القياس الحي (bench أ-10): قناة التفكير تستهلك نحو ثلثي التوليد (806 thinking
 * deltas مقابل 420 content deltas في تشغيل واحد) — حتى في الجولات الميكانيكية
 * (تنفيذ write/edit واضح بعد خطة معلنة). هذا الـ predicate يقرر إخفاء التفكير
 * للجولة التالية حسب حالة الـ turn:
 *
 *   إخفاء (suppress)  ⟺ لا فشل منذ بداية الـ turn + جولة أدوات نظيفة واحدة على
 *                       الأقل (streak ≥ 1).
 *   تفعيل (enabled)   ⟹ أي فشل (sticky لبقية الـ turn — الانضباط التصحيحي يحتاج
 *                       التفكير)، أو ما زلنا في الاستكشاف (لا أدوات منفذة).
 *
 * خيارات متعمدة موثقة:
 *   - failureSeen مقصود STICKY: بعد أول فشل يبقى التفكير مفعّلاً لبقية الـ turn
 *     حتى لو تبعتها جولات نظيفة (القاعدة المتفق عليها: بعد فشل → مفعّل؛
 *     التحفظ هنا مطلوب لأن الفشل قد يعيد فتح مشكلة تشخيصية).
 *   - الجولة الخضراء (red→green) جولة نظيفة عادية → تُكمل الـ streak → post-goal
 *     rounds تبقى مخفية التفكير ما دامت نظيفة.
 *   - لا علاقة هنا بسلّم استرداد الانهيار: attempt-2 هناك يسلّح الإخفاء عبر
 *     مساره الخاص (suppressThinkingForNextRequest) — الـ caller يجمعهما بـ OR.
 *
 * الواجهة: reducer نقي (nextThinkingDecision) + غلاف حالة (الكونترولر) للتوصيل
 * في المرحلة 2. لا يعرف الـ config ولا الـ agent. ── */

export interface AdaptiveState {
  /** جولات أدوات نظيفة متتالية (تصفّر عند الفشل وعند الجولات بلا تنفيذ) */
  mechanicalStreak: number;
  /** سُجّل أي فشل في هذا الـ turn؟ — sticky (انظر أعلاه) */
  failureSeen: boolean;
}

export const INITIAL_ADAPTIVE_STATE: AdaptiveState = { mechanicalStreak: 0, failureSeen: false };

export interface AdaptiveRoundFacts {
  /** نُفّذت أداة فعلية في هذه الجولة؟ (turnToolCalls > 0) */
  executedTools: boolean;
  /** الجولة انتهت بحالة فشل (أدوات بأخطاء / اختبار أحمر / بروتوكول مكسور)؟ */
  roundHasFailure: boolean;
  /** Package 17 Phase C: تحقق أخضر صريح (مثل نجاح pytest) يصفر failureSeen اللاصق. */
  verifiedGreen?: boolean;
}

export interface AdaptiveDecision {
  /** أخفِ التفكير في الجولة التالية؟ */
  suppressNext: boolean;
  state: AdaptiveState;
}

/** Reducer نقي: حالة الجولة السابقة + وقائع هذه الجولة → القرصة للحالة التالية. */
export function nextThinkingDecision(
  prev: AdaptiveState,
  facts: AdaptiveRoundFacts,
): AdaptiveDecision {
  const failureNow = facts.roundHasFailure === true;
  const greenReset = facts.verifiedGreen === true && !failureNow;
  const state: AdaptiveState = {
    mechanicalStreak: facts.executedTools && !failureNow ? prev.mechanicalStreak + 1 : 0,
    failureSeen: greenReset ? false : prev.failureSeen || failureNow,
  };
  const suppressNext = !state.failureSeen && state.mechanicalStreak >= 1;
  return { suppressNext, state };
}

/** الغلاف الحالة-ful للتوصيل في المرحلة 2: يُغذى بوقائع كل جولة ويرد إن كان
 *  يسلّح suppressThinkingForNextRequest للجولة التالية. */
export class AdaptiveThinkingController {
  private state: AdaptiveState = { ...INITIAL_ADAPTIVE_STATE };

  observeRound(facts: AdaptiveRoundFacts): boolean {
    const d = nextThinkingDecision(this.state, facts);
    this.state = d.state;
    return d.suppressNext;
  }

  reset(): void {
    this.state = { ...INITIAL_ADAPTIVE_STATE };
  }

  get debugState(): AdaptiveState {
    return { ...this.state };
  }
}

/* ── Package 22 Phase A: Red-Phase Thinking Suppression (Option 1) ───────────
 * During Red Phase (failing tests/verifications), grant exactly ONE diagnostic
 * round with thinking ENABLED for each distinct undiagnosed error fingerprint,
 * then suppress thinking on all subsequent Red-Phase rounds (`read`/`edit`/
 * repeated same-error `pytest`) until either:
 *   1) a NEW undiagnosed error fingerprint appears -> re-enables thinking for
 *      1 diagnostic round immediately; or
 *   2) tests pass (`verifiedGreen: true`) -> clears Red Phase immediately so
 *      Post-GREEN thinking returns to normal.
 * Standalone (zero runtime imports — preserves loop.test.cjs contract). ── */
export interface RedPhaseThinkingFacts {
  /** A verification/test command failed this round. */
  redVerify: boolean;
  /** A verification/test command passed cleanly this round (exiting Red Phase). */
  verifiedGreen: boolean;
  /** Optional canonical error fingerprint for distinguishing new errors. */
  errorFingerprint?: string;
  /** Deep RCA #2: explicit re-think trigger when fresh diagnostic probe output
   *  (e.g. pyrun), persistent-failure feedback, reflection gate, or anti-loop
   *  recovery requires genuine reasoning instead of blind tool retries. */
  rethinkRequested?: boolean;
}

export interface RedPhaseThinkingState {
  inRedPhase: boolean;
  diagnosticBudget: number;
  suppressedStreak: number;
  diagnosedFingerprints: string[];
}

/** Maximum consecutive suppressed Red-Phase rounds before automatically
 *  granting 1 fresh diagnostic thinking round so deep bugs never starve
 *  thinking across long debugging sequences (Deep RCA #2: 54-round lockout). */
export const RED_THINKING_REFRESH_INTERVAL = 5;

export class RedPhaseThinkingController {
  private inRedPhase = false;
  private diagnosticBudget = 0;
  private suppressedStreak = 0;
  private readonly diagnosed = new Set<string>();

  /** Explicitly grant 1 fresh thinking round (e.g. on loop-break or reflection). */
  grantDiagnosticRound(): void {
    this.diagnosticBudget = Math.max(this.diagnosticBudget, 1);
    this.suppressedStreak = 0;
  }

  observeRound(facts: RedPhaseThinkingFacts): boolean {
    if (facts.verifiedGreen && !facts.redVerify) {
      this.reset();
      return false;
    }
    if (facts.rethinkRequested) {
      if (facts.redVerify) {
        const rawFp = String(facts.errorFingerprint || "").trim().toLowerCase();
        this.diagnosed.add(rawFp || "__generic_red__");
        this.inRedPhase = true;
      }
      this.suppressedStreak = 0;
      this.diagnosticBudget = 1;
      return false;
    }
    if (facts.redVerify) {
      const rawFp = String(facts.errorFingerprint || "").trim().toLowerCase();
      const fp = rawFp || "__generic_red__";
      const isNewError = !this.inRedPhase || (rawFp !== "" && !this.diagnosed.has(fp));
      this.inRedPhase = true;
      if (isNewError) {
        this.diagnosed.add(fp);
        this.diagnosticBudget = 1;
        this.suppressedStreak = 0;
        return false;
      }
      this.suppressedStreak++;
      if (this.suppressedStreak >= RED_THINKING_REFRESH_INTERVAL) {
        this.suppressedStreak = 0;
        this.diagnosticBudget = 1;
        return false;
      }
      this.diagnosticBudget = 0;
      return true;
    }
    if (!this.inRedPhase) {
      return false;
    }
    if (this.diagnosticBudget > 0) {
      this.diagnosticBudget--;
    }
    if (this.diagnosticBudget === 0) {
      this.suppressedStreak++;
      if (this.suppressedStreak >= RED_THINKING_REFRESH_INTERVAL) {
        this.suppressedStreak = 0;
        this.diagnosticBudget = 1;
        return false;
      }
      return true;
    }
    return false;
  }

  reset(): void {
    this.inRedPhase = false;
    this.diagnosticBudget = 0;
    this.suppressedStreak = 0;
    this.diagnosed.clear();
  }

  get debugState(): RedPhaseThinkingState {
    return {
      inRedPhase: this.inRedPhase,
      diagnosticBudget: this.diagnosticBudget,
      suppressedStreak: this.suppressedStreak,
      diagnosedFingerprints: [...this.diagnosed],
    };
  }
}
