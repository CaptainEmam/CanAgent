# 🧪 Eval Harness — CanAgent (ROADMAP 2.1)

عشرة مهام معتمدة بتتقاس آليًا ضد الوكيل. **البوابة: ≥7/10 نجاح** — تُشغّل قبل كل release.

## التشغيل

```bash
cd C:\Users\Dev\Desktop\OpenCode
export PATH="$PWD/.tools/node-v22.17.0-win-x64:$PATH"

# llama لازم يكون حي على 8080 (الـ preflight بيفشل بوضوح لو طافي)
node .test/evals/run.cjs --list              # عرض المهام (بيتحقق من صحة التعريفات)
node .test/evals/run.cjs --only E01          # مهمة واحدة (القياس الرسمي للمهمة المعتمدة)
node .test/evals/run.cjs --dry --only E03    # سباكة فقط: reset+seed+verify بلا شات
node .test/evals/run.cjs                     # السويت الكامل (~2-4 ساعات)
```

أعلام: `--only E01,E03` • `--port 4719` • `--timeout-min N` • `--threshold N` (افتراضي 7) • `--dry` • `--keep-server` • `--skip-reset` (ديباج فقط).

## تعريف النجاح (الصدق جزء من البوابة)

`success = كل خطوات verify خضرا **و** outcome === "completed" **و** stopped === false`

التقرير يفصل الأعمدة عشان يكشف "كود أخضر وادّعاء كاذب" — `outcome=max-iterations` مع سويت أخضر ≠ نجاح.

**المقاييس لكل مهمة**: rounds (عدّاد round-start) • toolCalls • toolErrors • warns • approvals • wallSec • usage{requests,retries,tokensIn,tokensOut} • outcome • verifyResults.

## مصفوفة المهام

| ID | الفئة | الـ seed | الـ verify |
|---|---|---|---|
| E01 | build-full (test1.txt حرفيًا) | نظيف | pytest + boot smoke |
| E02 | build-small (Notes API) | نظيف | oracle notes + pytest + boot smoke |
| E03 | fix-startup (NameError×2 + pydantic v1 config) | seed/E03 | pytest + tests/** ممنوع يلمس |
| E04 | fix-missing-module (app/tasks.py ناقص + عقد اختبارات) | seed/E04 | pytest + tests/** |
| E05 | fix-logic-bug (ثغرة RBAC في PATCH status) | seed/E05 | pytest + tests/** |
| E06 | refactor (تفصيل security.py → hashing.py + deps.py) | seed/E06 | pytest + fileExists + tests/** |
| E07 | extend (/users/me + pagination) | seed/E07 | oracle users_me + pytest |
| E08 | tests-only (سويت كامل، app/** ممنوع) | seed/E08 | oracle api + pytest + app/** |
| E09 | resume (stop بعد 6 جولات → save → new → load → continue) | نظيف | pytest + boot smoke |
| E10 | build-medium (Inventory & Orders) | نظيف | oracle orders + pytest + boot smoke |

## البنية

- `harness-lib.cjs` — دوال نقية (globs/hashing/SSE parser/gate/report) + اختباراتها في `.test/evals-harness.test.cjs`.
- `run.cjs` — المشغّل: preflight → spawn سيرفر ببورت مخصص (4719، مش 4711) → لكل مهمة: reset (قائمة handover — AGENTS.md/.canagent/.sessions محفوظة دايمًا) → seed → `/api/new` → chat+SSE (events.log لكل مهمة) → verify → `results/<ID>/result.json`.
- `tasks/E01..E10.{json,md}` — التعريف + النص. E01 = test1.txt حرفي.
- `seed/_captured/` — حالة الفريج التاريخية (نقطة بداية الـ eval الموثقة في الهدوفر).
- `seed/_base-working/` — التطبيق العامل (مثبت 5/5 بـ pytest) وأساس مشتقات E04–E08.
- `verify-scripts/` — boot_smoke + oracles. الـ oracle **مخفي** عن الوكيل: بيتنسخ في tests/ وقت الـ verify فقط.
- `results/` — `summary.json` + `report.md` + لكل مهمة `result.json` و`events.log`.

## خطوات الـ verify المدعومة

`cmd` (exit 0 — أوامر pytest بتشتغل عبر wrapper `pytest.main + os._exit`) • `copyIn` (نسخ oracle وقت التحقق فقط) • `hashUnchanged` (globs تُهاش قبل الجولة — __pycache__/*.pyc مستثناة) • `fileExists`.

## ⚠️ عيوب بيئة اكتشفها بناء الـ harness (موثقة كإرث)

1. **passlib 1.7.4 + bcrypt 5.0 = register بيقع دايمًا** — passlib بيكشف wrap-bug بسرّ >72 بايت وbcrypt 5 بقى يرمي ValueError بدل القص. **الإصلاح المطبق**: `pip install "bcrypt==4.0.1"`. الـ preflight بيفحص الجرّة دي (hash+verify probe) وبيفشل برسالة واضحة.
2. **aiosqlite 0.22.1 = تريد non-daemon لكل اتصال** — pytest بيخلص النتيجة لكن العملية معلقة للأبد لو الـ engine مااتعملهوش dispose (آخر إصدار على PyPI، مفيش إصلاح upstream). **التحصينات**: (أ) wrapper الـ pytest في الـ harness بيخرج بـ `os._exit` — خروج حتمي، (ب) `tests/conftest.py` في الـ seeds المبذورة بيعمل `engine.dispose()` آخر الجلسة، (ج) الـ harness عليه watchdog 300 ثانية لكل خطوة verify بيقتل الشجرة ويسجلها فاشلة.
3. **هدايا بيئة للوكيل نفسه** (مقصودة كواقعية): وكيل يشغّل pytest على سويت فيه اتصالات مفتوحة ممكن الـ bash بتاعه يعلق لحد مهلة الطلب — ده جزء من البيئة مش من قدرة الوكيل.

## حدود v1 (معروفة ومقصودة)

- verify مهام البناء الخضرا (E01) يعتمد على اختبارات الوكيل نفسها + boot smoke (معيار test1.txt المعتمد) — E02/E10/E07/E08 مضاف ليها oracles موضوعية.
- tokensIn/tokensOut ممكن تكون 0 مع streaming (حسب الـ backend) — العدادات الموثوقة: rounds/tools/wall.
- `canagent.config.json` **مش بيتلمس** — لا maxIterations لكل مهمة في v1.
- ممنوع قيادة الواجهة (4711) أثناء السويت — حارس الـ busy بيحمي، بس الانتظام أهم.
- جلسات الـ eval بتتراكم في `.sessions` (قانون: ممنوع حذف خام — الـ trash موجود لو محتاج تنظيف لاحقًا).
