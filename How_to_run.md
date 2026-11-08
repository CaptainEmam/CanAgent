# How to Run — CanAgent 🚀

هذا الملف يشرح خطوات تشغيل الوكيل خطوة بخطوة.

---

## ⚡️ الخطوة 1 — شغّل سيرفر الموديل الأول (مهم!)

الوكيل مش بيشتغل لوحده — لازم يكون فيه سيرفر API شغال قبل كل حاجة. اختار الواحد المناسب ليك:

| البرنامج | طريقة التشغيل | العنوان |
|---|---|---|
| **LM Studio** | افتح البرنامج → تبويب "Developer" → "Start Server" | `http://localhost:1234/v1` |
| **Ollama** | من التيرمينال: `ollama serve` | `http://localhost:11434/v1` |
| **vLLM** | `vllm serve <model>` | `http://localhost:8000/v1` |
| **سحابي (OpenAI / OpenRouter / Groq / DeepSeek)** | مش محتاج حاجة محلية | انظر المثال تحت |

---

## 🔌 الخطوة 2 — اربط CanAgent بالسيرفر

افتح ملف **`canagent.config.json`** في جذر المشروع بأي محرر، وعدّل السطور دي:

```json
{
  "baseURL": "http://localhost:1234/v1",
  "model": "qwen2.5-coder:7b",
  "apiKey": ""
}
```

- **`baseURL`** ← عنوان سيرفرك (**مع `/v1` في الآخر**)
- **`model`** ← لازم يكون بالظبط زي الاسم اللي السيرفر بيعرضه (خطوة الـ check تحت تعرضهولك لو مش متأكد)
- **`apiKey`** ← سيبه فاضي للسيرفرات المحلية — لو API سحابي حط المفتاح بتاعك

### أمثلة جاهزة للنسخ

**LM Studio (محلي):**
```json
{ "baseURL": "http://localhost:1234/v1", "apiKey": "", "model": "qwen2.5-coder:7b" }
```

**Ollama (محلي):**
```json
{ "baseURL": "http://localhost:11434/v1", "apiKey": "", "model": "qwen2.5-coder:7b" }
```

**vLLM (محلي):**
```json
{ "baseURL": "http://localhost:8000/v1", "apiKey": "", "model": "Qwen/Qwen2.5-Coder-7B-Instruct" }
```

**OpenAI (سحابي):**
```json
{ "baseURL": "https://api.openai.com/v1", "apiKey": "sk-...", "model": "gpt-4o-mini" }
```

---

## ✅ الخطوة 3 — افحص الاتصال

افتح التيرمينال داخل مجلد المشروع واكتب:

```cmd
cd C:\Users\Dev\Desktop\CanAgent
canagent.cmd check
```

- ✔ **`✓ reachable`** + قائمة موديل → تمام، كمل للخطوة 4
- ✖ **`✗ cannot reach`** → السيرفر مش شغال أو العنوان غلط — راجع الخطوة 1 و 2

---

## 🖥️ الخطوة 4 — شغّل الواجهة (التيرمينال التفاعلي)

```cmd
canagent.cmd
```

هتفتح لك واجهة زي دي:

```
╔════════════════════════════════════════════╗
║   CanAgent — local code agent              ║
╚════════════════════════════════════════════╝
  model: qwen2.5-coder:7b
  api:   http://localhost:1234/v1
  cwd:   C:\Users\Dev\Desktop\OpenCode

> _
```

اكتب أي طلب بالعربي أو بالإنجليزي واضغط **Enter**، مثلًا:

```
> اشرح لي بنية هذا المشروع
> اعمل ملف test.js يطبع hello world وشغله
> continue          ← لو المهمة طويلة واتوقفت
```

### 🎬 اللي هتشوفه أثناء الشغل

تنفيذ الأدوات يظهر مباشرة:

```
┌─ 📂 list .
└─ ✓ list
┌─ ⚙️  bash npm test
   $ npm test
└─ ✓ bash
```

وقبل أي أمر خطر هتظهر **بطاقة موافقة**:

```
┌─ AUTHORIZATION REQUESTED ────────────
│ tool: bash
│ npm install express
└─ approve? (y = yes / anything = no)
```

اكتب **`y`** = موافقة · أي حاجة تانية = رفض.

---

## ⌨️ أوامر الواجهة

| الأمر | الوظيفة |
|---|---|
| `/help` | كل الأوامر |
| `/new` | جلسة جديدة (تصفير السياق) |
| `/model <id>` | تبديل الموديل فورًا — مثل: `/model qwen2.5-coder:14b` |
| `/url <address>` | تبديل السيرفر فورًا — مثل: `/url http://localhost:11434/v1` |
| `/models` | عرض الموديلات المتاحة |
| `/perm <tool> <allow|ask|deny>` | تغيير الصلاحيات فورًا |
| `/save` / `/load` / `/sessions` | حفظ واسترجاع الجلسات |
| `/history` | عرض المحادثة الحالية |
| `/exit` | خروج (أو Ctrl+C مرتين) |

---

## 🎯 مهمة واحدة بدون واجهة

```cmd
canagent.cmd prompt "اعمل ملف README يسجل خطوات التثبيت"
```

---

## 📂 العمل على مشروع تاني (مجلد مختلف)

الوكيل بيشتغل افتراضيًا على المجلد اللي بتحطة التيرمينال، لكن استخدم **`--dir`** عشان تحدد أي مجلد مشروع من أي مكان:

```cmd
rem من داخل مجلد OpenCode:
canagent.cmd --dir "D:\projects\my-app"
canagent.cmd --dir "D:\projects\my-app" --prompt "اشرح بنية المشروع"
canagent.cmd --dir "C:\Users\Dev\Desktop\my-site" check
```

كل حاجة هتعملها الأدوات (قراءة/كتابة/تعديل/أوامر) هتكون **محصورة جوه المجلد اللي حددته `--dir`** — حماية إلزامية.

---

## 🏠 ملاحظة: العربي في التيرمينال

لو الكلام العربي بيطلع مقلوب أو مقطع — السبب إن الكونسول القديمة (conhost) بتاعة Windows مش بتدعم RTL صح:

| الحل | التأثير |
|---|---|
| استخدم **Windows Terminal** بدل CMD العادي | يعرض العربي شبه صحيح |
| الحل الجذري | **واجهة الويب (Web UI)** — المتصفح بيحترم العربي 100% |

- في Windows 11: Windows Terminal مثبتة أصلًا — افتح CMD من جواها بدل نافذة conhost.
- في Windows 10: نزّلها ببلاش من Microsoft Store (اسمها "Windows Terminal").

---

## 📝 ملخص السطور الأربعة

```cmd
1)  شغل سيرفر الموديل (LM Studio / Ollama / vLLM)
2)  عدّل canagent.config.json
3)  canagent.cmd check     ← لازم تشوف ✓ reachable
4)  canagent.cmd           ← استمتع 🎉
```

---

## 🆘 حل مشاكل شائعة

| المشكلة | الحل |
|---|---|
| ✗ cannot reach | تأكد إن السيرفر اشتغل، وأن `baseURL` فيه `/v1` آخر العنوان، وأن رقم الـ port مكتوب صح |
| خطأ 404 على `/models` | مش مشكلة كبيرة — بعض السيرفرات مش بتدعمها، جرب `canagent.cmd` مباشرة |
| الردود فاضية | قم بفحص اسم الموديل في `canagent.config.json` — لازم يكون موجود في قائمة `/models` |
| الموديل بيظهر نص بدل ما ينفذ أداة | استخدم موديل أكبر ومخصص للأكواد (7B وما فوق مثل `qwen2.5-coder-*`) |
| مهلة انتهت (timeout) | زوّد `requestTimeoutMs` في الـ config (موديلات السيرفرات المحلية البطيئة) |
