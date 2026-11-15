/* NATIVE PROMPT — unit coverage for src/agent/native_prompt.ts (deep-dive P3:
 * the module had zero direct test coverage).
 * يثبت:
 *  a) الترويسة تحمل cwd والتاريخ الفعليين الممرَّرين.
 *  b) القوانين الصلبة والقانون اللغوي وpure-chat موجودون.
 *  c) لا محتوى قديم خاص بجلسة (chaos_cluster — السبب الموثق لإعادة الكتابة).
 *  d) deterministic: نداءان بنفس المدخلات → نص واحد حرفياً. */
const { nativeSystemPrompt } = require("../dist/agent/native_prompt.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  const CWD = "C:\\tmp\\proj-alpha";
  const DATE = "2026-11-15";

  /* ── (a) header carries the real cwd + date ── */
  const p = nativeSystemPrompt(CWD, DATE);
  assert(typeof p === "string" && p.length > 500, "np a1) returns a substantial non-empty string");
  assert(p.includes(CWD), "np a2) the passed cwd appears verbatim");
  assert(p.includes(DATE), "np a3) the passed date appears verbatim");

  /* ── (b) the hard laws are present ── */
  assert(p.includes("HARD RULES"), "np b1) HARD RULES section present");
  assert(p.includes("PURE-CHAT"), "np b2) pure-chat carve-out present");
  assert(p.includes("LANGUAGE"), "np b3) language-mirroring law present");
  assert(p.includes("EVIDENCE ONLY"), "np b4) evidence-only law present");
  assert(p.includes("VERIFY"), "np b5) verify-with-real-execution law present");
  assert(p.includes("TASK STATE"), "np b6) plan/task-state section present");
  assert(p.includes("AGENTS.md"), "np b7) workspace-memory (AGENTS.md) section present");

  /* ── (c) no stale session-specific content (the rewrite's whole reason) ── */
  assert(!p.includes("chaos_cluster"), "np c1) no stale chaos_cluster session content");
  assert(!p.includes("test_bugfix_env"), "np c2) no stale benchmark task names");

  /* ── (d) deterministic ── */
  assert(nativeSystemPrompt(CWD, DATE) === p, "np d1) same inputs → byte-identical output");

  console.log(fail === 0 ? `\nNATIVE PROMPT: ${pass} PASS / 0 FAIL` : `\nNATIVE PROMPT: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("NATIVE-PROMPT ERROR:", e.stack); process.exit(1); });
