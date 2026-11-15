/* WORKFLOW TOOLS — unit coverage for src/tools/workflow-tools.ts (deep-dive P3:
 * the tool-schema shell was only exercised indirectly through the engine).
 * يثبت:
 *  a) السجل الكامل موجود بالأسماء المتوقعة (1:1 مع skill الـ dynamic-workflows).
 *  b) كل أداة لها spec سليم: اسم snake_case، وصف حقيقي، parameters، وrun قابل
 *     للاستدعاء.
 *  c) لا تكرار في الأسماء (التسجيل الصامت فوق بعضه كان سيبتلع أداة).
 *  d) الأدوات الداخلية لا تُعلن (internal flag يظل محترماً إن وُجد). */
const { workflowTools } = require("../dist/tools/workflow-tools.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const EXPECTED = [
  "create_workflow",
  "wait_workflow",
  "fill_workflow_hole",
  "answer_workflow_question",
  "amend_workflow",
  "resume_workflow_run",
  "get_workflow_run",
  "list_workflow_runs",
  "eval_workflow_snippet",
  "save_workflow",
  "list_saved_workflows",
];

(async () => {
  /* ── (a) the full registry ── */
  assert(Array.isArray(workflowTools) && workflowTools.length >= EXPECTED.length,
    `wt a1) registry is an array of >= ${EXPECTED.length} tools (got ${Array.isArray(workflowTools) ? workflowTools.length : typeof workflowTools})`);
  const names = new Set(workflowTools.map((t) => t.spec.name));
  for (const want of EXPECTED) {
    assert(names.has(want), `wt a2) tool "${want}" is registered`);
  }

  /* ── (b) every tool has a sound spec ── */
  for (const t of workflowTools) {
    const n = t.spec.name;
    assert(typeof n === "string" && /^[a-z][a-z0-9_]*$/.test(n), `wt b) "${n}" — snake_case name`);
    assert(typeof t.spec.description === "string" && t.spec.description.length >= 20, `wt b) "${n}" — real description`);
    assert(t.spec.parameters && typeof t.spec.parameters === "object", `wt b) "${n}" — parameters object present`);
    assert(typeof t.run === "function", `wt b) "${n}" — run is callable`);
    assert(t.spec.internal !== true, `wt b) "${n}" — advertised (not internal)`);
  }

  /* ── (c) no duplicate names ── */
  assert(names.size === workflowTools.length, "wt c) no duplicate tool names (silent overwrite would swallow a tool)");

  /* ── (d) the skill mapping holds: CreateWorkflow ≈ create_workflow etc. ── */
  const create = workflowTools.find((t) => t.spec.name === "create_workflow");
  assert(create.spec.description.includes("CreateWorkflow"), "wt d1) create_workflow documents the skill mapping");
  const fill = workflowTools.find((t) => t.spec.name === "fill_workflow_hole");
  assert(fill.spec.description.includes("FillWorkflowHole"), "wt d2) fill_workflow_hole documents the skill mapping");

  console.log(fail === 0 ? `\nWORKFLOW TOOLS: ${pass} PASS / 0 FAIL` : `\nWORKFLOW TOOLS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("WORKFLOW-TOOLS ERROR:", e.stack); process.exit(1); });
