> 🌐 [English](README.md) | **العربية**

# CanAgent 🤖

وكيل برمجي محلي ومستقل (Autonomous Coding Agent) — يخطّط، يقرأ، يكتب ويعدّل الكود، يختبر المشروع فعليًا (اختبارات وحدة + فحص ساكن + تحقق حي بالمتصفح وسطح المكتب + مراجعة كود)، ويسلّمه جاهزًا للعمل مع **أي موديل محلي أو سحابي** (`llama.cpp` · Ollama · LM Studio · vLLM · OpenAI · Anthropic · Gemini · OpenRouter).

```text
┌────────────────────────────────────────────────────────────┐
│   الواجهات: تطبيق Electron (سيرفر مُشرف بورت ثابت +         │
│   إعادة اتصال تلقائي) · TUI تفاعلية · HTTP API محلي         │
├────────────────────────────────────────────────────────────┤
│   نواة الوكيل: آلة حالة Lifecycle Phase FSM · حرس سلوكي    │
│   شامل (لكل النماذج) · وكيل تشخيص بسياق نظيف معزول         │
│   وكيل مراجعة مستقل (Reviewer) · ذاكرة AGENTS.md           │
├────────────────────────────────────────────────────────────┤
│   الأدوات (45+): read · write · edit · ast_read · bash     │
│   (مُصنِّف أوامر ثلاثي الطبقات) · diagnostics · run_tests   │
│   · plan · explore · review · browser_* · computer_* · MCP │
├────────────────────────────────────────────────────────────┤
│   الأمان: لقطات shadow-git مع undo · سجن مسارات + روابط      │
│   إخفاء تلقائي للأسرار · موافقات ask للأوامر الخطرة         │
├────────────────────────────────────────────────────────────┤
│   المزودون: أي API متوافق مع OpenAI + Anthropic + Gemini   │
│   + فكّ تشفير قنوات harmony/gemma + استرجاع انحراف النماذج  │
└────────────────────────────────────────────────────────────┘
```

> **قوانين مساحة العمل والتطوير** موثقة في [`AGENTS.md`](AGENTS.md)، والترخيص في [`LICENSE`](LICENSE) (Apache-2.0)، وإشعارات الحزم في [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

---

## 📦 تحميل تطبيق سطح المكتب (Windows `.exe`)

يمكنك تحميل نسخ الويندوز المبنية تلقائيًا وشفافًا من الكود عبر **GitHub Actions** من صفحة [الإصدارات (Releases)](https://github.com/CaptainEmam/CanAgent/releases):

* **`CanAgent-Setup-<version>.exe`** — مثبّت ويندوز كامل مع اختصار على سطح المكتب.
* **`CanAgent-Portable-<version>.exe`** — نسخة محمولة تعمل مباشرة بدون تثبيت.
* **`SHA256SUMS.txt`** — للتحقق من سلامة الملف عبر `Get-FileHash`.

> **ملاحظة:** لأن التطبيق مفتوح المصدر وغير موقّع تجاريًا بعد، قد يعرض Windows SmartScreen تنبيهًا عند أول تشغيل — اضغط **More info → Run anyway** (أو شغّله من الكود المصدري أدناه).

---

## 🚀 التشغيل السريع (من الكود المصدري)

```bash
git clone https://github.com/CaptainEmam/CanAgent.git
cd CanAgent
npm install
npm run build
npm run setup   # فحص الاتصال بالسيرفر + قائمة الموديلات
npm start       # تشغيل الواجهة التفاعلية
```

أو على ويندوز مباشرة عبر `canagent.cmd`:

```cmd
canagent.cmd            ← تشغيل الواجهة (يعمل build تلقائي أول مرة)
canagent.cmd check      ← فحص الاتصال بالسيرفر + قائمة الموديلات المتاحة
canagent.cmd prompt "اشرح لي بنية هذا المشروع"
```

---

## 🔌 ربطه بسيرفرك المحلي أو API

انسخ `canagent.config.example.json` إلى **`canagent.config.json`** وعدّله:

| الحقل | الوصف |
|---|---|
| `baseURL` | عنوان الـ API — **بما في ذلك `/v1`** |
| `model` | اسم الموديل كما يظهر عند السيرفر |
| `apiKey` | اتركه فارغًا للسيرفرات المحلية |
| `maxIterations` | أقصى عدد جولات أدوات في مهمة واحدة |
| `requestTimeoutMs` | مهلة كل طلب بالمللي ثانية |
| `permissions` | صلاحيات الأدوات الخطرة (`allow` / `ask` / `deny`) |

### متغيرات البيئة (تتجاوز ملف الإعدادات)
`AGENT_BASE_URL` · `AGENT_API_KEY` · `AGENT_MODEL`

---

## 🧪 التحقق والاختبارات

```bash
npm run ci   # فحص الأنواع + البناء + تدقيق التراخيص + 149 ملف اختبار
```

---

## 🤝 المساهمة والرعاية

* راجع [CONTRIBUTING.md](CONTRIBUTING.md) لطريقة المساهمة وتقديم Pull Requests.
* لدعم تطوير المشروع ورعايته: [GitHub Sponsors — CaptainEmam](https://github.com/sponsors/CaptainEmam).
