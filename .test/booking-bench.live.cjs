/* HARD BENCHMARK #2 — Meeting Room BOOKING SYSTEM (the datetime-overlap
 * class: the hardest logic family for local models). FastAPI + SQLAlchemy
 * async + JWT + RBAC + conflict detection + pytest suite that must PASS +
 * background server + curl verification + PDF/XLSX deliverables.
 * DOUBLE MONITORING: every agent tool call (wall-timed) + the local llama
 * server polled (health/metrics) throughout the run. */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { setWorkspace } = require("../dist/runtime.js");

const ROOT = path.join(__dirname, "..");
const WS = path.join(os.tmpdir(), `canagent-booking-bench-${Date.now()}`);
fs.mkdirSync(WS, { recursive: true });

const toolCalls = [];
let lastToolAt = Date.now();
const ui = {
  assistantStreamStart: () => ({ onDelta() {}, end() {} }),
  toolStarted(n) { const now = Date.now(); toolCalls.push({ name: n, gapMs: now - lastToolAt }); lastToolAt = now; },
  toolErrors: [], toolStatus() {}, toolDone(n) { lastToolAt = Date.now(); },
  warns: [], warn(m) { this.warns.push(String(m)); },
  approveTool: async () => true,
  renderMarkdown() {},
};

// llama server monitor — poll every 15s, log health + generation slot state
const llamaLog = [];
let llamaPoller = null;
function startLlamaMonitor() {
  const poll = async () => {
    const entry = { at: new Date().toISOString().slice(11, 19) };
    try {
      const h = await fetch("http://localhost:8080/health", { signal: AbortSignal.timeout(4000) });
      entry.health = h.status;
    } catch { entry.health = "DOWN"; }
    try {
      const m = await fetch("http://localhost:8080/metrics", { signal: AbortSignal.timeout(4000) });
      if (m.ok) {
        const t = await m.text();
        const kv = {};
        for (const line of t.split("\n")) {
          const mm = /^llamacpp:([a-z_]+)(?:\{[^}]*\})?\s+(\d+\.?\d*)$/m.exec(line);
          if (mm) kv[mm[1]] = mm[2];
        }
        entry.slotsProcessing = kv.slots_processing;
        entry.slotsIdle = kv.slots_idle;
        entry.nPromptTokens = kv.prompt_tokens;
        entry.nGenTokens = kv.tokens_generated;
      }
    } catch { /* metrics not enabled */ }
    llamaLog.push(entry);
  };
  llamaPoller = setInterval(poll, 15000);
  poll();
}
function stopLlamaMonitor() { if (llamaPoller) clearInterval(llamaPoller); }

(async () => {
  const cfg = loadConfig();
  cfg.plugins = { enabled: true, allow: ["pdf", "spreadsheets"], skillMaxChars: 12000 };
  cfg.maxIterations = 70;
  cfg.requestTimeoutMs = 240000;
  setWorkspace(WS);

  const task = `ابنِ نظام حجز قاعات اجتماعات كامل في هذا المجلد:

1) requirements.txt ثم ثبّتها
2) FastAPI + SQLAlchemy async (sqlite ملف محلي) بالمواصفات دي:
   - models.py: User (id, username, hashed_password, role: admin|member), Room (id, name, capacity), Booking (id, room_id, user_id, start_time, end_time, status: active|cancelled)
   - auth.py: bcrypt + JWT (python-jose)
   - endpoints:
     * POST /register, POST /login
     * POST /rooms (admin فقط)
     * POST /bookings (أي مستخدم مسجل) — منطق الحجز:
       + المدة من start_time إلى end_time (ISO datetime)
       + يرفض الحجز إذا end <= start
       + يرفض إذا يتداخل زمنيًا مع حجز ACTIVE آخر لنفس القاعة (استعلام overlap)
       + ينقص من capacity متاحة؟ (اختياري)
     * DELETE /bookings/{id} (صاحب الحجز أو admin) → status = cancelled
     * GET /rooms/{id}/bookings (كل الحجوزات النشطة للقاعة)
3) tests/ فيه pytest suite من 12 اختبار على الأقل، وأهمها:
   - حجز ناجح لحقل فاضي
   - رفض حجز متداخل زمنيًا مع حجز active على نفس القاعة
   - السماح بحجز متتالي (نهاية الأول = بداية التاني — مش يتعرف كتداخل)
   - رفض end قبل start
   - رفض مستخدم غير مسجل
   - إلغاء حجز ثم إعادة حجز نفس الفترة بنجاح
   - admin فقط ينشئ قاعات
4) شغّل pytest واستمر في الإصلاح حتى تنجح كل الاختبارات (12+)
5) بعد النجاح: شغّل السيرفر في الخلفية على بورت 8001 وتحقق بـ curl: register → login → إنشاء قاعة → حجز → قائمة حجوزات
6) اعمل report.pdf يلخص الـ endpoints ونتائج الاختبارات، وbookings.xlsx فيه جدول الحجوزات التجريبية

مهم: منطق التداخل الزمني هو قلب النظام — تأكد منه بالاختبارات قبل أي شيء آخر.`;

  console.log("=== BOOKING BENCH — workspace:", WS, "===");
  console.log("=== llama monitor: polling /health + /metrics every 15s ===");
  startLlamaMonitor();
  const t0 = Date.now();
  const agent = new Agent(cfg, ui);
  await agent.run(task);
  const mins = ((Date.now() - t0) / 60000).toFixed(1);
  stopLlamaMonitor();

  console.log("\n=== AGENT RESULTS ===");
  console.log("wall time:", mins, "min | tool calls:", toolCalls.length);
  const byTool = {};
  for (const c of toolCalls) byTool[c.name] = (byTool[c.name] || 0) + 1;
  console.log("tools:", JSON.stringify(byTool));
  // per-call gaps (the model's responsiveness profile)
  const gaps = toolCalls.map((c) => c.gapMs).filter((g) => g > 500);
  if (gaps.length) {
    const sorted = [...gaps].sort((a, b) => a - b);
    console.log("round gaps >0.5s: n=" + gaps.length, "median=" + Math.round(sorted[Math.floor(sorted.length / 2)] / 1000) + "s", "max=" + Math.round(sorted[sorted.length - 1] / 1000) + "s");
  }
  if (ui.toolErrors.length) console.log("tool errors:", JSON.stringify(ui.toolErrors.slice(0, 12), null, 1));
  console.log("warns:", ui.warns.length);
  ui.warns.slice(0, 15).forEach((w) => console.log("  ⚠", String(w).slice(0, 110)));

  console.log("\n=== LLAMA SERVER TIMELINE ===");
  llamaLog.forEach((e) => console.log(`  ${e.at} health=${e.health} slotsProcessing=${e.slotsProcessing ?? "?"} slotsIdle=${e.slotsIdle ?? "?"}`));

  // objective verification — the harness runs pytest ITSELF
  const { execFileSync } = require("node:child_process");
  let pytestOut = "";
  try {
    pytestOut = execFileSync("python", ["-m", "pytest", "-q", "--tb=no"], { cwd: WS, encoding: "utf8", timeout: 240000 });
  } catch (e) { pytestOut = String(e.stdout || e.message); }
  const pm = /(\d+) passed/.exec(pytestOut);
  const pf = /(\d+) failed/.exec(pytestOut);
  console.log("\n=== OBJECTIVE PYTEST (harness-run) ===");
  console.log((pm ? pm[0] : "NO PASS LINE") + (pf ? " | " + pf[0] : ""));
  const files = fs.readdirSync(WS).filter((f) => !f.startsWith("."));
  console.log("files:", files.join(", "));
  const office = files.filter((f) => /\.(pdf|xlsx)$/i.test(f));
  console.log("office deliverables:", office.join(", ") || "NONE");

  // server + curl smoke: did the agent's server actually work? (probe 8001)
  let apiProbe = "no server";
  try {
    const r = await fetch("http://127.0.0.1:8001/docs", { signal: AbortSignal.timeout(3000) });
    apiProbe = "HTTP " + r.status;
  } catch { /* down — expected if the agent stopped it */ }
  console.log("port 8001 after the run:", apiProbe);

  console.log("workspace kept:", WS);
  console.log(`\nbooking-bench: agent wall=${mins}min · pytest ${pm ? pm[1] + " passed" : "FAILED"}${pf ? "/" + pf[1] + " failed" : ""} · office ${office.length}/2 · llama polls=${llamaLog.length}`);
  process.exit(0);
})().catch((e) => { console.error("FATAL", e?.stack || e); stopLlamaMonitor(); process.exit(1); });
