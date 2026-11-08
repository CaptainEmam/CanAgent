/* HARD BENCHMARK — a genuinely difficult project for the agent loop:
 * Inventory Management API (FastAPI + SQLAlchemy + JWT + RBAC) with a real
 * pytest suite that must PASS, plus office deliverables (PDF + XLSX).
 * This is the same difficulty class that cost the OLD agent 3h21m / 133
 * rounds before the loop fixes — the telemetry gives the before/after.
 * Model-dependent, minutes-to-tens-of-minutes; run on demand. */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { setWorkspace } = require("../dist/runtime.js");

const ROOT = path.join(__dirname, "..");
const WS = path.join(os.tmpdir(), `canagent-hard-bench-${Date.now()}`);
fs.mkdirSync(WS, { recursive: true });

const toolCalls = [];
const ui = {
  assistantStreamStart: () => ({ onDelta() {}, end() {} }),
  toolStarted(n) { toolCalls.push(n); },
  toolErrors: [], toolStatus() {}, toolDone() {}, toolError(n, e) { this.toolErrors.push(n + ": " + String(e).slice(0, 120)); },
  warns: [], warn(m) { this.warns.push(m); },
  approveTool: async () => true,
  renderMarkdown() {},
};

(async () => {
  const cfg = loadConfig();
  cfg.plugins = { enabled: true, allow: ["pdf", "spreadsheets"], skillMaxChars: 12000 };
  cfg.maxIterations = 60;
  cfg.requestTimeoutMs = 240000;
  setWorkspace(WS);

  const task = `ابنِ نظام إدارة مخزون كامل في هذا المجلد:

1) ملف requirements.txt ثم ثبّتها
2) تطبيق FastAPI + SQLAlchemy (قاعدة بيانات sqlite ملف محلي) بهذا الشكل:
   - models.py: User (id, username, hashed_password, role: admin|manager), Product (id, name, quantity, price), Order (id, product_id, quantity, status: pending|done)
   - auth.py: تشفير كلمة المرور (passlib bcrypt) + إنشاء وتوثيق JWT (python-jose)
   - endpoints: POST /register, POST /login, POST /products (manager فقط), GET /products (أي مستخدم مسجل), POST /orders (manager فقط — يجب أن ينقص كمية المنتج تلقائيًا ويرفض إذا الكمية غير كافية), PATCH /orders/{id}/status (admin فقط)
3) مجلد tests فيه pytest suite شامل (10 اختبارات على الأقل): تسجيل، دخول، رفض غير المصرح، إنشاء منتج، نقص المخزون عند الطلب، رفض الطلب عند نقص الكمية، صلاحيات الـ PATCH
4) شغّل pytest واستمر في الإصلاح حتى تنجح كل الاختبارات
5) بعد نجاح الاختبارات: اعمل report.pdf يسرد الـ endpoints ونتيجة الاختبارات، وملف tests-summary.xlsx فيه جدول (اسم الاختبار، الحالة)

مهم: لا تدّعي الإنجاز قبل أن ترى بنفسك سطر نجاح pytest الكامل.`;

  console.log("=== HARD BENCH — workspace:", WS, "===");
  const t0 = Date.now();
  const agent = new Agent(cfg, ui);
  await agent.run(task);
  // small-model reality: the first reply is often a PROSE plan with zero
  // tool calls — the turn "ends" as chat. Like a real user, send ONE
  // execution follow-up before judging.
  if (toolCalls.length === 0) {
    const last = [...agent.visibleMessages()].reverse().find((m) => m.role === "assistant" && m.content && m.content.trim());
    console.log("first reply was PROSE-ONLY:", JSON.stringify((last?.content || "").slice(0, 220)));
    console.log(">>> sending execution follow-up (user behavior)");
    await agent.run("نفّذ الخطة الآن فعليًا بأدواتك خطوة بخطوة — ابدأ بكتابة الملفات.");
  }
  const mins = ((Date.now() - t0) / 60000).toFixed(1);

  console.log("\n=== AGENT RESULTS ===");
  console.log("wall time:", mins, "min | tool calls:", toolCalls.length);
  const byTool = {};
  for (const n of toolCalls) byTool[n] = (byTool[n] || 0) + 1;
  console.log("tools:", JSON.stringify(byTool));
  if (ui.toolErrors.length) console.log("tool errors:", JSON.stringify(ui.toolErrors.slice(0, 10), null, 1));
  console.log("warns:", ui.warns.length);
  const lastText = [...agent.visibleMessages()].reverse().find((m) => m.role === "assistant" && m.content && m.content.trim());
  console.log("final assistant text (first 400):", JSON.stringify((lastText?.content || "").slice(0, 400)));
  ui.warns.slice(0, 12).forEach((w) => console.log("  ⚠", String(w).slice(0, 110)));

  // objective verification: run pytest OURSELVES
  const { execFileSync } = require("node:child_process");
  let pytestOut = "";
  try {
    pytestOut = execFileSync("python", ["-m", "pytest", "-q", "--tb=no"], { cwd: WS, encoding: "utf8", timeout: 180000 });
  } catch (e) { pytestOut = String(e.stdout || e.message); }
  const pm = /(\d+) passed/.exec(pytestOut);
  const pf = /(\d+) failed/.exec(pytestOut);
  console.log("\n=== OBJECTIVE PYTEST (run by the harness, not the agent) ===");
  console.log((pm ? pm[0] : "no pass line") + (pf ? " | " + pf[0] : "") );
  const files = fs.readdirSync(WS).filter((f) => !f.startsWith("."));
  console.log("files:", files.join(", "));
  const office = files.filter((f) => /\.(pdf|xlsx)$/i.test(f));
  console.log("office deliverables:", office.join(", ") || "NONE");
  console.log("workspace kept for inspection:", WS);
  console.log(`\nhard-bench: agent wall=${mins}min · pytest ${pm ? pm[1] + " passed" : "FAILED"}${pf ? "/" + pf[1] + " failed" : ""} · office files ${office.length}/2`);
  process.exit(0);
})().catch((e) => { console.error("FATAL", e?.stack || e); process.exit(1); });
