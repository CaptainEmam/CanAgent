/* ── GOAL ANCHOR V2 (معالجة انجراف الهدف — bench 0, 2026-11-14) ──────────────
 * الجلسات متعددة المهام تحت الضغط انحرفت: المرساة المثبتة (أول رسالة مستخدم)
 * وسجل Tier2 ("OBJECTIVE: what the user ORIGINALLY asked") كانا يعيدان توجيه
 * الموديل إلى المهمة الأولى — حية: الجلسة المضغوطة (12k) أعدت بناء T1 في دور
 * T3 وأعلنت completed بلا T2/T3 (false-completed 2/3).
 *
 * الهدف v2: المرساة تدور لكل turn — الرسالة المثبتة = آخر رسالة مستخدم حقيقية
 * (المهمة الحالية)، والمهام السابقة تتحول لسطر COMPLETED TASKS. الجلسات
 * أحادية المهمة: آخر رسالة = الأولى → سلوك مطابق حرفياً.
 *
 * شروط الدوران (نفس شروط الـ objective الأصلي): نص ≥ 20 حرفاً وليس كلمة
 * استئناف (continue/كمل...). خلف flag goalAnchorV2 — OFF = no-op حرفي. ── */

export interface GoalAnchorState {
  /** هدف المهمة الحالية (آخر رسالة مستخدم حقيقية) */
  primary: string | null;
  /** مهام سابقة في نفس الجلسة (one-liners) — سياق تاريخي لا يعاد تنفيذه */
  completed: string[];
  /** MISLABEL FIX (deep dive 2026-11-15): مهام انتهت aborted/unverified —
   *  لا يجوز أن تُعلن COMPLETED ("do not redo")؛ تُعرض UNFINISHED حتى
   *  يستأنفها المستخدم أو يكملها. تُنقل إلى completed عند الإثبات. */
  unfinished: string[];
}

export const INITIAL_GOAL_STATE: GoalAnchorState = { primary: null, completed: [], unfinished: [] };

const RESUME_RE =
  /^(?:continue|resume|proceed|go on|keep going|كمل|اكمل|أكمل|تابع|استمر)(?:[\s.,!?:;-]+(?:from where you stopped\b[\s\S]*|please|now|شغلك|من حيث توقفت[\s\S]*))?$/i;
const MAX_COMPLETED = 8;

/** Detect short user resume commands AND CanAgent's UI auto-resume prompt
 *  ("Continue from where you stopped. Do NOT repeat previously failed...") so
 *  resuming an interrupted task NEVER overwrites `goal.primary` (Deep RCA #6). */
export function isResumePrompt(userText: string): boolean {
  const s = userText.trim().replace(/\s+/g, " ");
  if (!s) return true;
  return RESUME_RE.test(s);
}

export function summarizePrompt(userText: string): string | null {
  const s = userText.trim().replace(/\s+/g, " ");
  if (s.length <= 20) return null; // رسائل قصيرة = استئناف/رد، ليست مهمة جديدة
  if (isResumePrompt(s)) return null;
  return s.slice(0, 240);
}

/** Reducer نقي: حالة المرساة + رسالة مستخدم جديدة → الحالة التالية.
 *  flagOn=false → الحالة كما هي حرفياً (no-op — السلوك القديم).
 *  MISLABEL FIX (deep dive 2026-11-15): lastTurnCompleted=false يعني أن
 *  المهمة السابقة انتهت aborted/unverified/max-iterations — دفعها إلى
 *  completed ("do not redo") كان يعلن شغلاً ناقصاً منجزاً. المهمة الناقصة
 *  تذهب إلى unfinished (لا تُنسى ولا تُعلن منجزة)، وتُنقل إلى completed عند
 *  إثبات الإنجاز. الافتراضي true يحفظ سلوك المتصلين القدامى (الاختبارات). */
export function rotateGoalAnchor(
  prev: GoalAnchorState,
  userText: string,
  flagOn: boolean,
  lastTurnCompleted = true,
): GoalAnchorState {
  if (!flagOn) return prev;
  const summary = summarizePrompt(userText);
  if (!summary) return prev;
  const prevUnfinished = prev.unfinished ?? []; // legacy callers pass {primary, completed} only
  if (!prev.primary) return { primary: summary, completed: prev.completed, unfinished: prevUnfinished };
  if (prev.primary === summary) return prev; // نفس المهمة (round لاحق لنفس الطلب)
  if (lastTurnCompleted) {
    return {
      primary: summary,
      completed: [...prev.completed, prev.primary].slice(-MAX_COMPLETED),
      unfinished: prevUnfinished.filter((t) => t !== prev.primary), // resumed → proven → done
    };
  }
  return {
    primary: summary,
    completed: prev.completed,
    unfinished: [...prevUnfinished, prev.primary].slice(-MAX_COMPLETED),
  };
}

/** سطر COMPLETED TASKS للحقن — null حين لا توجد مهام سابقة. */
export function completedTasksNote(completed: string[]): string | null {
  if (!completed.length) return null;
  return (
    "COMPLETED TASKS (context history — do not redo): " +
    completed.map((t, i) => `${i + 1}. ${t.slice(0, 80)}`).join(" | ")
  );
}

/** MISLABEL FIX: سطر UNFINISHED TASKS للحقن — المهام التي توقفت قبل
 *  الإثبات (abort/unverified). الليبل الصادق: قد تحتاج استئنافاً. */
export function unfinishedTasksNote(unfinished: string[]): string | null {
  if (!unfinished?.length) return null;
  return (
    "UNFINISHED TASKS (stopped before verification — may need resuming; do not claim them done): " +
    unfinished.map((t, i) => `${i + 1}. ${t.slice(0, 80)}`).join(" | ")
  );
}

/** سistema الـ Tier2 ledger: تحت الـ flag يتصحح هدف التلخيص إلى المهمة
 *  الحالية + قائمة المهام المنتهية (القديم كان يلخص "what the user ORIGINALLY
 *  asked" — يعيد توجيه الموديل للمهمة الأولى بعد كل compaction). */
export function compactSystemPrompt(base: string, flagOn: boolean, completed: string[]): string {
  if (!flagOn) return base;
  const note = completedTasksNote(completed);
  return (
    base +
    "\nOBJECTIVE CORRECTION (multi-task session): OBJECTIVE = the CURRENT task (the LATEST user message) — " +
    "NOT the first message of the session. Earlier finished tasks: list them in a COMPLETED TASKS line." +
    (note ? `\n${note}` : "")
  );
}
