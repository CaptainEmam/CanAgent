/* OFFICE E2E — the REAL CanAgent agent loop (its own decisions, its own
 * guards, its own verification culture) given a compound Arabic office task,
 * using the five new built-in plugins. Runs against the local model server.
 * Not part of run-all (model-dependent, minutes-long). */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { setWorkspace } = require("../dist/runtime.js");

const ROOT = path.join(__dirname, "..");
const WS = path.join(os.tmpdir(), `canagent-office-e2e-${Date.now()}`);
fs.mkdirSync(WS, { recursive: true });

const toolCalls = [];
const ui = {
  assistantStreamStart: () => ({ onDelta() {}, end() {} }),
  toolStarted(n) { toolCalls.push(n); },
  toolErrors: [], toolStatus() {}, toolDone() {}, toolError(n, e) { this.toolErrors.push(n + ": " + e); },
  warns: [], warn(m) { this.warns.push(m); },
  approveTool: async () => true,
  renderMarkdown() {},
};

(async () => {
  const cfg = loadConfig();
  cfg.plugins = { enabled: true, allow: ["pdf", "spreadsheets", "presentations"], skillMaxChars: 12000 };
  cfg.maxIterations = 30;
  cfg.requestTimeoutMs = 240000;
  setWorkspace(WS);

  const task = "اعمل لي ملف PDF اسمه report.pdf فيه فقرتين عن مشروع CanAgent (وكيل برمجة محلي)، " +
    "وملف Excel اسمه data.xlsx فيه جدول من 4 صفوف: صف عناوين (المهمة، الحالة) و3 مهام بحالات مختلفة، " +
    "وبعده اعمل عرض تقديمي deck.pptx فيه سلايد بعنوان 'ملخص المشروع' ونقطتين عن المشروع. " +
    "تأكد إن الملفات الثلاثة اتعملت فعلاً قبل ما تقول إن المهمة خلصت.";

  console.log("=== OFFICE E2E — workspace:", WS, "===");
  const t0 = Date.now();
  const agent = new Agent(cfg, ui);
  await agent.run(task);
  const mins = ((Date.now() - t0) / 60000).toFixed(1);

  console.log("\n=== RESULTS ===");
  console.log("wall time:", mins, "min | rounds of tool calls:", toolCalls.length);
  const byTool = {};
  for (const n of toolCalls) byTool[n] = (byTool[n] || 0) + 1;
  console.log("tools used:", JSON.stringify(byTool));
  if (ui.toolErrors.length) console.log("tool errors seen by the agent:", JSON.stringify(ui.toolErrors, null, 1));

  const files = fs.readdirSync(WS).filter((f) => !f.startsWith("."));
  console.log("files produced:", files.join(", ") || "NONE");
  const has = (ext) => files.some((f) => f.toLowerCase().endsWith(ext));
  let pass = 0, fail = 0;
  const assert = (c, m) => { c ? pass++ : fail++; console.log((c ? "PASS  " : "FAIL  ") + m); };
  assert(has(".pdf"), "E2E: a real .pdf file exists (agent chose pdf_create)");
  assert(has(".xlsx"), "E2E: a real .xlsx file exists (agent chose xlsx_create)");
  assert(has(".pptx"), "E2E: a real .pptx file exists (agent chose pptx_create)");
  for (const f of files.filter((f) => /\.(pdf|xlsx|pptx)$/i.test(f))) {
    const sz = fs.statSync(path.join(WS, f)).size;
    console.log(`  ${f}: ${(sz / 1024).toFixed(1)}KB`);
    assert(sz > 500, `file sanity: ${f} has real content`);
  }
  console.log(`\noffice-e2e: ${pass} passed, ${fail} failed`);
  fs.rmSync(WS, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e?.stack || e); process.exit(1); });
