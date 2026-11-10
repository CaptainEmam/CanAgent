# CanAgent 🤖

وكيل برمجي محلي (Local Coding Agent) — يقرأ ويعدّل الكود وينفذ أوامر تلقائيًا داخل مجلد مشروعك، ويعمل مع **أي سيرفر API متوافق مع OpenAI** (محلي أو سحابي).

```
┌────────────────────────────────────────────────────────────┐
│   الواجهات: تطبيق Electron (سيرفر مُشرف بورت ثابت +         │
│   إعادة اتصال تلقائي) · TUI تفاعلية · HTTP API محلي         │
├────────────────────────────────────────────────────────────┤
│   نواة الوكيل: Agent Loop · حرس سلوكي شامل (كل النماذج)     │
│   ضغط سياق تلقائي · استرجاع بروتوكول متعدد العائلات         │
│   مهارات تُحمَّل ميكانيكيًا حسب المهمة · ذاكرة AGENTS.md      │
├────────────────────────────────────────────────────────────┤
│   الأدوات (14+): read · write · edit · bash (مُصنِّف أوامر    │
│   ثلاثي الطبقات) · glob · grep · list · walk · explore ·    │
│   plan · run_tests · snap_diff · research · skill           │
├────────────────────────────────────────────────────────────┤
│   الأمان: لقطات shadow-git مع undo · سجن مسارات + روابط      │
│   جلسات مُخزنة بإصدارات · موافقات ask للأوامر الخطرة         │
├────────────────────────────────────────────────────────────┤
│   المزودون: أي API متوافق مع OpenAI (llama-server · Ollama  │
│   · LM Studio · vLLM · OpenAI · OpenRouter) + فكّ تشفير      │
│   قنوات harmony/gemma + استرجاع انحراف Qwen                 │
├────────────────────────────────────────────────────────────┤
│   إضافات: نظام plugins (MCP + تصفح + سطح مكتب) · سجل        │
│   تلمترية محلي · سوق مهارات الإضافات                        │
└────────────────────────────────────────────────────────────┘
```

> **البنية الكاملة** موثقة في `HANDOVER.md` (أدق مستند للمسار الجديد)، وخطة التطوير في `ROADMAP.md`، وتقرير التدقيق الشامل في `Desktop\CanAgent_Audit_Report.md`.

---

## 🚀 التشغيل السريع

المشروع **مكتفٍ ذاتيًا**: نسخة Node.js الخاصة به مضمّنة في مجلد `.tools\` — لا تحتاج تثبيت Node عالميًا ولا صلاحيات admin.

```cmd
canagent.cmd            ← تشغيل الواجهة (يعمل build تلقائي أول مرة)
canagent.cmd check      ← فحص الاتصال بالسيرفر + قائمة الموديلات المتاحة
canagent.cmd prompt "اشرح لي بنية هذا المشروع"    ← مهمة واحدة بدون واجهة
```

أو بواسطة npm (لو Node متوفر في المسار):

```
npm install && npm run setup   ← فحص الاتصال
npm start                      ← الواجهة التفاعلية
```

---

## 🔌 ربطه بسيرفرك المحلي أو API

عدّل ملف **`canagent.config.json`** (في جذر المشروع):

| الحقل | الوصف |
|---|---|
| `baseURL` | عنوان الـ API — **بما في ذلك `/v1`** |
| `model` | اسم الموديل كما يظهر عند السيرفر |
| `apiKey` | اتركه فارغًا للسيرفرات المحلية |
| `maxIterations` | أقصى عدد أدوات متتالية في مهمة واحدة (افتراضي 30) |
| `requestTimeoutMs` | مهلة كل طلب بالمللي ثانية (افتراضي 300 ثانية) |
| `contextCharLimit` | حد السياق بالأحرف — تقليم تلقائي عند التجاوز |
| `permissions` | صلاحيات الأدوات الخطرة (تحت) |

### أمثلة جاهزة للنسخ

<details>
<summary>LM Studio (محلي)</summary>

```json
{ "baseURL": "http://localhost:1234/v1", "apiKey": "", "model": "qwen2.5-coder:7b" }
```
شغّل "Local Server" من داخل LM Studio أولًا.
</details>

<details>
<summary>Ollama (محلي)</summary>

```json
{ "baseURL": "http://localhost:11434/v1", "apiKey": "", "model": "qwen2.5-coder:7b" }
```
ملاحظة: نزّل موديل يدعم الـ tools مثل `qwen2.5-coder:7b` — القوالب الصغيرة (<3B) قد لا تلتزم ببروتوكول الأدوات.
</details>

<details>
<summary>vLLM (محلي)</summary>

```json
{ "baseURL": "http://localhost:8000/v1", "apiKey": "", "model": "Qwen/Qwen2.5-Coder-7B-Instruct" }
```
</details>

<details>
<summary>OpenAI / سحابي</summary>

```json
{ "baseURL": "https://api.openai.com/v1", "apiKey": "sk-...", "model": "gpt-4o-mini" }
```

يعمل أيضًا مع: OpenRouter · Groq · DeepSeek ...أي خدمة توفر `/v1/chat/completions`.
</details>

> 💡 بدل تعديل الملف، تستطيع تغيير كل شيء أثناء التشغيل:
> `/url http://localhost:11434/v1` · `/model qwen2.5-coder:14b` · `/perm bash allow`

---

## 🛡️ الصلاحيات والأمان

الأدوات الخطرة تمر بنظام صلاحيات (في `permissions`):

| الأداة | الوظيفة |
|---|---|
| `bash` `ask` | تنفيذ أوامر شل — يسألك قبل كل أمر |
| `bash` `allow` | تنفيذ بدون سؤال (لا تستخدمه مع موديلات غير مختبرة) |
| `bash` `deny` | تعطيل التنفيذ تمامًا |
| `write` / `edit` | تعديل الملفات — داخل جذر المشروع فقط |

- **كتابة/تعديل الملفات محصورة داخل مجلد المشروع منعًا نهائيًا** — أي مسار خارجي يرفض مع رسالة.
- أوامر كارثية مثل `rm -rf /` و`format` **ممنوعة في الكود نفسه** بغض النظر عن الصلاحيات.
- عند `ask` تظهر بطاقة طلب صريحة داخل الطرفية تكتب `y` أو أي شيء آخر للرفض.

---

## 💬 أوامر الواجهة

```
/help        عرض كل الأوامر
/new         جلسة جديدة (تصفير السياق)
/model <id>  تبديل الموديل فورًا
/url <api>   تبديل نقطة الاتصال فورًا
/models      عرض موديلات السيرفر الحالي
/perm <tool> <allow|ask|deny>  صلاحية فورية
/save        حفظ الجلسة
/load <file> استرجاع جلسة
/sessions    قائمة الجلسات المحفوظة
/history     عرض المحادثة الحالية
/exit        خروج
```

---

## 🧪 اختبار سريع بدون موديل حقيقي

يوجد سيرفر اختبار وهمي متوافق مع OpenAI في `.test\mock-server.cjs`:

```cmd
node .test\mock-server.cjs    ← يشتغل على المنفذ 4321
rem عدّل canagent.config.json إلى localhost:4321 ثم:
canagent.cmd check
```

يستخدم للتحقق من الحلقة كاملة (streaming → tool call → نتيجة → رد) دون أي موديل.

---

## 🏗️ بنية الكود

```
src/
├── main.ts                 ← نقطة الدخول, --check, one-shot mode
├── config.ts               ← تحميل/حفظ canagent.config.json + متغيرات البيئة
├── runtime.ts              ← cwd المشروع
├── types.ts                ← عقود الأدوات
├── agent/
│   ├── prompt.ts           ← System Prompt قوي (قواعد + بروتوكول الأدوات)
│   ├── native_prompt.ts    ← Native Tool-Calling Prompt
│   ├── gemma_prompt.ts     ← Gemma 4 Prompt + بروتوكول <mtool>
│   ├── guards.ts           ← حواجز الحماية (Loops, Churn, Failure Streaks)
│   ├── subagent.ts         ← وكيل البحث الفرعي (Explore Subagent)
│   ├── ledger.ts           ← سجل تغييرات الجلسة (Ledger)
│   └── agent.ts            ← Agent Loop + ضغط السياق الذكي + معالجة الأخطاء
├── tools/
│   ├── index.ts            ← 14+ أداة: read, write, edit, bash, pyrun, glob, grep, list, walk, plan, explore, remember, webfetch + workflow
│   ├── bashguard.ts        ← مصنف الأمان لأوامر الصدفة (Allow / Ask / Deny)
│   ├── browser.ts          ← أتمتة المتصفح عبر CDP
│   └── computer.ts         ← التحكم بسطح المكتب (Computer Use)
├── plugins/                ← محرك الإضافات (MCP stdio/HTTP) والمهارات (Skills)
├── workflow/               ← محرك مسارات العمل القابلة للاستئناف (Typed Workflows)
├── server/                 ← سيرفر الواجهة الرسومية + الجلسات + التلمترية + اللقطات
├── providers/openai.ts     ← عميل OpenAI-compatible + streaming SSE + fallback
└── ui/
    ├── tui.ts              ← واجهة readline: live stream, موافقات, أوامر
    └── ansi.ts             ← ألوان ANSI بدون مكتبات خارجية
```

**صفر اعتماديات وقت التشغيل** — الكود يعتمد فقط على Node المدمج، أسرع وأخف.

### متغيرات البيئة (تجاوز الملف)
`AGENT_BASE_URL` · `AGENT_API_KEY` · `AGENT_MODEL`

---

## ⚠️ نصائح للموديلات المحلية

- أفضل النتائج مع موديلات مخصصة للأكواد: `qwen2.5-coder-*` · `codestral` · `deepseek-coder-v2` · `codegemma:7b`
- كلما زاد حجم الموديل زادت دقة صياغة كتل `<mtool>` — ابدأ بـ 7B على الأقل.
- إذا كان السيرفر لا يدعم Streaming SSE، الوكيل يتراجع تلقائيًا إلى الطلب العادي.
