/* ── OBJECTIVE GUARD (معالجة انجراف الهدف — phase 2, 2026-11-14) ─────────────
 * المرحلة 1 (goal-anchor) دارت المرساة؛ المشكلة المتبقية: الموديل يعلن
 * "completed" بينما مهمته الحالية لم تُلمس إطلاقاً — أحداث الـ turn كتبت/
 * شغّلت ملفات مهمة أخرى (أعيد بناء T1 في دور T3 على البنش المضغوط: false-
 * completed 2/3).
 *
 * الحارس محلي ونقي، بلا أي model call:
 *  - يستخرج أسماء الملفات/الدوال من رسالة المستخدم (tokens) — دليل "ماذا
 *    طُلب فعلياً".
 *  - يقارنها بأحداث الـ turn (مسارات write/edit، أوامر bash، كود pyrun).
 *  - اكتمال بلا أي دليل مطابق → إشعار واحد (سقف 2 للجلسة كلها) وقيود في
 *    سجل المهام — لا rollback للـ workspace إطلاقاً ولا لمس لنص الـ prompt
 *    الأساسي (لا حقن في التاريخ ولا في الـ system prompt).
 * خلف flag objectiveGuard — OFF = no-op حرفي (لا استخراج، لا أحداث، لا
 * إشعارات، pinned by tests). ── */

export interface ObjectiveGuardEvent {
  kind: "write" | "edit" | "bash" | "pyrun";
  detail: string;
}

export interface TaskLedgerEntry {
  /** المهمة المطلوبة (رسالة المستخدم مختزلة) */
  task: string;
  /** أسماء الملفات/الدوال المستخرجة من الرسالة */
  tokens: string[];
  /** الأحداث المطابقة (أول 8) */
  evidence: string[];
  verdict: "evidenced" | "no-evidence";
}

/** امتدادات الملفات المعروفة — يمنع شبه-الامتدادات ("e.g", "vs."، أرقام
 *  النسخ "v2.5") من أن تُحتسب أسماء ملفات. */
const KNOWN_EXT =
  "py|ts|tsx|js|jsx|mjs|cjs|go|rs|java|rb|php|cs|md|json|txt|html|css|scss|sh|bat|ps1|yml|yaml|toml|ini|cfg|sql|vue|svelte|swift|kt|c|h|cpp|hpp|lua|dart|xml|csv";
const FILE_RE = new RegExp(`(?:[\\w.-]+[/\\\\])*[\\w.-]+\\.(${KNOWN_EXT})\\b`, "gi");
/** أسلوب الاستدعاء: parse_record() / doThing() */
const CALL_RE = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)/g;
/** snake_case identifiers (دوال/متغيرات بيثونية غالباً) */
const SNAKE_RE = /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/gi;
/** camelCase / PascalCase identifiers */
const CAMEL_RE = /\b([a-z]+(?:[A-Z][a-z0-9]+)+)\b/g;
/** backticks: أعلى ثقة — `parse_record` و `src/parser.py` بلا قيود */
const TICKED_RE = /`([^`\n]{3,80})`/g;

const MAX_TOKENS = 16;

/** استخراج أسماء الملفات/الدوال من نص المستخدم — [] حين لا شيء محدد
 *  (سؤال/محادثة عامة → الحارس لا يقيّم ذلك الـ turn إطلاقاً). */
export function extractTaskTokens(userText: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (t: string): void => {
    const norm = t.trim().replace(/\\+/g, "/");
    if (norm.length < 3 || norm.length > 120) return;
    const key = norm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(norm);
  };
  for (const m of userText.matchAll(TICKED_RE)) add(m[1]);
  for (const m of userText.matchAll(FILE_RE)) add(m[0]);
  for (const m of userText.matchAll(CALL_RE)) add(m[1]);
  for (const m of userText.matchAll(SNAKE_RE)) add(m[1]);
  for (const m of userText.matchAll(CAMEL_RE)) add(m[1]);
  return out.slice(0, MAX_TOKENS);
}

/** مطابقة token ضد تفصيلة حدث: يحتويها بعد تطبيع الفواصل (parser.py يطابق
 *  src/parser.py و python parser.py — الدالة parse_record تطابق أي أثر). */
function containsToken(hay: string, needle: string): boolean {
  return hay.length > 0 && needle.length >= 3 && hay.includes(needle);
}

/** الأحداث المطابقة لأي token — كل حدث يُحسب مرة واحدة (break على أول مطابقة). */
export function evidenceMatch(tokens: string[], events: ObjectiveGuardEvent[]): string[] {
  const ev: string[] = [];
  for (const e of events) {
    const hay = e.detail.replace(/\\+/g, "/").toLowerCase();
    for (const t of tokens) {
      if (containsToken(hay, t.replace(/\\+/g, "/").toLowerCase())) {
        ev.push(`${e.kind}: ${e.detail.slice(0, 120)}`);
        break;
      }
    }
  }
  return ev;
}

export interface TurnVerdict {
  evidenced: boolean;
  evidence: string[];
}

/** تقييم اكتمال turn واحد. بلا tokens (رسالة عامة) = evidenced تلقائياً —
 *  الحارس لا يزعج المحادثة. */
export function evaluateTurnCompletion(tokens: string[], events: ObjectiveGuardEvent[]): TurnVerdict {
  if (!tokens.length) return { evidenced: true, evidence: [] };
  const evidence = evidenceMatch(tokens, events);
  return { evidenced: evidence.length > 0, evidence };
}

/** سجل المهام: إلحاقي، مقيد (آخر 20 task فقط)، وسقف إشعارات بحد أقصى 2
 *  للجلسة — كل no-evidence تتجاوز السقف تُسجَّل دون إشعار. */
const MAX_ENTRIES = 20;
export const MAX_GUARD_WARNS = 2;

/** أفعال تصريحية للمهمة — وجودها يلغي قراءة CHAT_ONLY كـ"إجابة شات": قواعد
 *  النطاق داخل نصوص المهام الحقيقية ("لا تنشئ ملفات جديدة ولا تعدّل غيرها")
 *  تطابق أنماط "بدون ملفات" حرفياً مع أنها تكليف عمل لا طلب إجابة نصية
 *  (حية: مهمة الـ saboteur — الحارس انصرف عن الحكم بالكامل). اتجاه الخطأ
 *  مقصود نحو الحكم لا الصمت: سوء طابق هنا = تقييم إضافي، لا نقطة عمياء. */
const TASK_ACTION_RE =
  /(عدّ?ل|أضف|اضف|أصلح|اصلح|صلح|أنشئ|انشئ|حدّث|شغّل|شغل|نفّذ|أكمل|اكمل|أصلحها|fix|add|modify|edit|update|implement|refactor|repair|create|run)/i;

/** قرار "هذا turn محادثة لا مهمة": raw CHAT_ONLY match يُحسب فقط حين لا
 *  يحوي النص فعل تصريحي للمهمة. */
export function isChatOnlyTurn(userText: string, chatOnlyRaw: boolean): boolean {
  if (!chatOnlyRaw) return false;
  return !TASK_ACTION_RE.test(userText);
}

export class ObjectiveGuardLedger {
  readonly entries: TaskLedgerEntry[] = [];
  private warnCount = 0;

  get warnsUsed(): number {
    return this.warnCount;
  }

  canWarn(): boolean {
    return this.warnCount < MAX_GUARD_WARNS;
  }

  noteWarn(): void {
    if (this.canWarn()) this.warnCount++;
  }

  record(entry: TaskLedgerEntry): void {
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
  }

  /** سطر مختصر للعرض/الاختبارات: آخر N قيود "task → verdict". */
  tailLines(n = 5): string[] {
    return this.entries.slice(-n).map(
      (e) => `${e.verdict === "evidenced" ? "✓" : "✗"} ${e.task}${e.evidence.length ? ` — ${e.evidence.length} event(s)` : ""}`,
    );
  }
}
