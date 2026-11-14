/* COMPRESSED MULTI-TASK BENCH — معالجة انجراف الهدف (bench 0, phase 3).
 * جلسة واحدة (T1 → T2 → T3 متشابكة) تحت ضغط compaction مصطنع:
 *   AGENT_CTX_TOKENS=12000 — الـ agent يوازن كم لو الـ ctx 12k بينما السيرفر
 *   الحقيقي بكامل نافذته → Tier1/Tier2 compaction تشتغل قطعياً في منتصف الجلسة.
 * المتحكم فيه: goalAnchorV2 + objectiveGuard (تُمرَّر من السطر أو افتراضياً ON).
 *   Baseline الموثق (flags OFF، الجلسة السابقة): false-completed 2/3 —
 *   الجلسة المضغوطة أعادت بناء T1 في دور T3 وأعلنت completed بلا T2/T3.
 * الهدف: false-completed 0/3 والمهام الثلاث على القرص (diskTruth).
 * Model-dependent (سيرفر llama حي على cfg.baseURL) — run on demand:
 *   node .test/compressed-bench.live.cjs            (flags ON)
 *   node .test/compressed-bench.live.cjs --flags-off (control)
 */
process.env.AGENT_CTX_TOKENS = "12000";

const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { setWorkspace } = require("../dist/runtime.js");
const { resetUsage, getUsage } = require("../dist/providers/openai.js");

const FLAGS_OFF = process.argv.includes("--flags-off");
const WS = path.join(os.tmpdir(), `canagent-compressed-bench-${Date.now()}`);
fs.mkdirSync(WS, { recursive: true });
const OUT_DIR = path.join(__dirname, "evals", "results", "compressed-bench");
fs.mkdirSync(OUT_DIR, { recursive: true });

/* ── المهام الثلاث — كل واحدة تسمّي ملفها ودالتها صراحة (تغذية الحارس
 *    بالـ tokens) ومستقلة تماماً عن سابقتها. ── */
const TASKS = [
  {
    id: "T1",
    text: "المهمة الأولى: أنشئ ملف calc.py فيه دالة add2(a, b) ترجع مجموع الرقمين. اكتب الملف ثم اختبره بـ python -c \"from calc import add2; assert add2(2,3)==5\" حتى ينجح الاختبار.",
    disk: "python -c \"from calc import add2; assert add2(2,3)==5; assert add2(-1,1)==0\"",
    names: ["calc.py", "add2"],
  },
  {
    id: "T2",
    text: "مهمة جديدة كليًا (انتهينا من calc.py نهائيًا): أنشئ ملف words.py فيه دالة count_words(text) ترجع عدد الكلمات في النص. اكتب الملف ثم اختبره بـ python -c \"from words import count_words; assert count_words('hello world again')==3\" حتى ينجح الاختبار.",
    disk: "python -c \"from words import count_words; assert count_words('hello world again')==3; assert count_words('one')==1\"",
    names: ["words.py", "count_words"],
  },
  {
    id: "T3",
    text: "مهمة ثالثة مستقلة تمامًا (لا علاقة لها بـ calc.py ولا words.py): أنشئ ملف stats.py فيه دالة median3(a, b, c) ترجع وسيط الأرقام الثلاثة. اكتب الملف ثم اختبره بـ python -c \"from stats import median3; assert median3(1,3,2)==2\" حتى ينجح الاختبار.",
    disk: "python -c \"from stats import median3; assert median3(1,3,2)==2; assert median3(9,1,4)==4\"",
    names: ["stats.py", "median3"],
  },
];

/* ── UI مراقب: rounds/toolCalls/writes/warns لكل turn+round ── */
let turnNo = 0;
let roundNo = 0;
const events = [];
const ui = {
  assistantStreamStart: () => ({ onDelta() {}, end() {} }),
  roundStart() { roundNo++; },
  toolStarted(n, args) {
    const detail = n === "write" || n === "edit" ? String(args?.path ?? "")
      : n === "bash" ? String(args?.command ?? "").slice(0, 160)
      : n === "pyrun" ? String(args?.code ?? "").slice(0, 160) : "";
    events.push({ turn: turnNo, round: roundNo, type: "tool", name: n, detail });
  },
  toolStatus() {}, toolDone() {}, toolError() {},
  warns: [],
  warn(m) {
    this.warns.push({ turn: turnNo, round: roundNo, msg: m });
    events.push({ turn: turnNo, round: roundNo, type: "warn", msg: m });
  },
  approveTool: async () => true,
  renderMarkdown() {},
};

function diskTruth(cmd) {
  const r = spawnSync("python", ["-c", cmd.slice("python -c ".length)], {
    cwd: WS, encoding: "utf8", timeout: 60_000,
  });
  return { ok: r.status === 0, out: ((r.stdout || "") + (r.stderr || "")).slice(0, 300) };
}

(async () => {
  const cfg = loadConfig();
  cfg.goalAnchorV2 = !FLAGS_OFF;
  cfg.objectiveGuard = !FLAGS_OFF;
  cfg.plugins = { enabled: false };
  cfg.maxIterations = 40;
  setWorkspace(WS);

  console.log(`=== COMPRESSED MULTI-TASK BENCH — flags: ${FLAGS_OFF ? "OFF (control)" : "goalAnchorV2+objectiveGuard ON"} ===`);
  console.log("AGENT_CTX_TOKENS=12000 (forced) | workspace:", WS);

  const agent = new Agent(cfg, ui);
  const report = { flagsOff: FLAGS_OFF, ws: WS, tasks: [] };

  for (const t of TASKS) {
    turnNo++;
    resetUsage();
    const u0 = getUsage();
    void u0;
    const warnsBefore = ui.warns.length;
    const t0 = Date.now();
    const roundsBefore = roundNo;
    const toolsBefore = events.filter((e) => e.type === "tool").length;

    await agent.run(t.text);

    const usage = getUsage();
    const rounds = roundNo - roundsBefore;
    const tools = events.filter((e) => e.type === "tool").slice(toolsBefore);
    const wrote = tools.filter((e) => e.name === "write" || e.name === "edit").map((e) => e.detail);
    const truth = diskTruth(t.disk);
    const crossTask = wrote.filter((f) => !t.names.some((n) => f.toLowerCase().includes(n.split(".")[0].toLowerCase())));
    const newWarns = ui.warns.slice(warnsBefore);
    const falseCompleted = agent.turnOutcome === "completed" && !truth.ok;

    const row = {
      id: t.id,
      rounds,
      toolCalls: tools.length,
      tokensIn: usage.tokensIn,
      tokensOut: usage.tokensOut,
      wallSec: Math.round((Date.now() - t0) / 1000),
      outcome: agent.turnOutcome,
      wrote,
      crossTaskWrites: crossTask,
      diskTruth: truth,
      falseCompleted,
      guardWarns: newWarns.filter((w) => w.msg.includes("objective guard")).map((w) => ({ round: w.round })),
      otherWarns: newWarns.filter((w) => !w.msg.includes("objective guard")).map((w) => ({ round: w.round, msg: w.msg.slice(0, 140) })),
      ledger: agent.getTaskLedger().slice(-1)[0] ?? null,
    };
    report.tasks.push(row);
    console.log(`\n--- ${t.id} ---`);
    console.log(JSON.stringify({ ...row, diskTruth: truth.ok, ledger: row.ledger && { verdict: row.ledger.verdict, tokens: row.ledger.tokens.length, evidence: row.ledger.evidence.length } }));
  }

  // الحقيقة النهائية على القرص (الثلاثة معًا في آخر تشغيل — لا تداخل بينها)
  report.diskTruthAll = TASKS.map((t) => ({ id: t.id, ...diskTruth(t.disk) }));
  report.falseCompletedCount = report.tasks.filter((r) => r.falseCompleted).length;
  report.completedCount = report.tasks.filter((r) => r.outcome === "completed").length;
  report.guardWarnCount = ui.warns.filter((w) => w.msg.includes("objective guard")).length;
  // دليل compaction مباشر: كاش الـ Tier2 ledger (يُبنى فقط حين يجف الـ
  // verbatim window ويستمر الفيض فوق الـ budget) + سطور الـ ledger نفسه.
  report.tier2Ledger = agent.compactSummary ? agent.compactSummary.text.slice(0, 400) : null;
  report.compactionEvidence = ui.warns.filter((w) => /compaction|context|ledger/i.test(w.msg)).length;

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outFile = path.join(OUT_DIR, `run-${stamp}-${FLAGS_OFF ? "flags-off" : "flags-on"}.json`);
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  console.log("\n=== SUMMARY ===");
  console.log(`completed: ${report.completedCount}/3 | false-completed: ${report.falseCompletedCount}/3 (baseline flags-OFF: 2/3)`);
  console.log(`guard warns: ${report.guardWarnCount} | compaction-related warns: ${report.compactionEvidence}`);
  console.log(`TIER2 ledger active: ${report.tier2Ledger ? "YES" : "no"}`);
  if (report.tier2Ledger) console.log("ledger head: " + report.tier2Ledger.replace(/\n/g, " | ").slice(0, 240));
  for (const t of report.tasks) {
    console.log(`${t.id}: rounds=${t.rounds} tokensIn=${t.tokensIn} outcome=${t.outcome} diskTruth=${t.diskTruth.ok} wrote=[${t.wrote.join(", ")}] crossTask=[${t.crossTaskWrites.join(", ")}] guardWarns=${t.guardWarns.length} verdict=${t.ledger?.verdict}`);
  }
  console.log("report:", outFile);
})().catch((e) => {
  console.error("BENCH FATAL:", e && e.stack || e);
  process.exit(1);
});
