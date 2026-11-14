/* REAL-TASK RUNNER — مرحلة الاستخدام الفعلي (ADR-002: البنch مسار مغلق).
 * تشغيل مهمة حقيقية واحدة عبر الـ agent كما هو — بدون أي override للبيئة:
 * flags من canagent.config.json، الـ ctx الحقيقي من السيرفر، الحرس من الكود.
 * المراقبة فقط: timeline لكل جولة (wall time لكل round)، أحداث الأدوات،
 * warns، watchdog إحباط (افتراضي 15 دقيقة)، ونتيجة الحقيقة على القرص.
 *
 * الاستخدام:
 *   node .test/real-task-runner.cjs "<workspace>" "<task text>" [--timeout-min N]
 */
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const { setWorkspace } = require("../dist/runtime.js");

const WS = path.resolve(process.argv[2] || "");
const TASK = process.argv[3] || "";
const timeoutIdx = process.argv.indexOf("--timeout-min");
const TIMEOUT_MS = (timeoutIdx > -1 ? Number(process.argv[timeoutIdx + 1]) : 15) * 60_000;
if (!WS || !TASK) { console.error("usage: node real-task-runner.cjs <workspace> <task> [--timeout-min N]"); process.exit(2); }

/* ── المراقبة: timeline حي — كل جولة تُطبع لحظة انتهائها بمدتها وأدواتها ── */
let roundNo = 0;
let roundStartAt = Date.now();
const timeline = [];
const SLOW_ROUND_MS = 90_000; // جولة أبطأ من كده = تُسجل كـ"بطيئة"
let currentRoundTools = [];
let turnStartAt = Date.now();

const ui = {
  assistantStreamStart: () => ({ onDelta() {}, end() {} }),
  roundStart() {
    if (roundNo > 0) {
      const dur = Date.now() - roundStartAt;
      timeline.push({ round: roundNo, ms: dur, tools: currentRoundTools, slow: dur > SLOW_ROUND_MS });
      console.log(`[t+${((Date.now() - turnStartAt) / 1000).toFixed(1)}s] round ${roundNo}: ${(dur / 1000).toFixed(1)}s` +
        (currentRoundTools.length ? ` tools=[${currentRoundTools.map((t) => t.name).join(", ")}]` : " (text-only)") +
        (dur > SLOW_ROUND_MS ? "  ⚠ SLOW" : ""));
    }
    roundNo++;
    roundStartAt = Date.now();
    currentRoundTools = [];
  },
  toolStarted(n, args) {
    // full arg visibility: read/ast_read carry path+offset/limit/symbol —
    // the ast_read A/B measurement needs the LINES READ, not just the tool
    let detail = "";
    if (n === "write" || n === "edit") detail = String(args?.path ?? "") + (args?.anchor ? ` anchor=${args.anchor}` : "") + (n === "edit" && !args?.anchor ? " (no anchor)" : "");
    else if (n === "bash") detail = String(args?.command ?? "").slice(0, 100);
    else if (n === "pyrun") detail = String(args?.code ?? "").slice(0, 100);
    else if (n === "read") detail = String(args?.path ?? "") + (args?.offset ? ` @${args.offset}` : "") + (args?.limit ? ` (limit ${args.limit})` : "") + (args?.offset || args?.limit ? "" : " (FULL FILE)");
    else if (n === "ast_read") detail = String(args?.path ?? "") + (args?.symbol ? ` symbol=${args.symbol}` : " (TOC)");
    else if (args && Object.keys(args).length) detail = JSON.stringify(args).slice(0, 100);
    currentRoundTools.push({ name: n, detail });
    console.log(`[t+${((Date.now() - turnStartAt) / 1000).toFixed(1)}s]   ▶ ${n} ${detail}`);
  },
  toolStatus() {}, toolDone() {}, toolError(n, e) { console.log(`[t+${((Date.now() - turnStartAt) / 1000).toFixed(1)}s]   ✗ ${n}: ${String(e).slice(0, 120)}`); },
  warns: [],
  warn(m) {
    this.warns.push(m);
    console.log(`[t+${((Date.now() - turnStartAt) / 1000).toFixed(1)}s] ⚠ ${m}`);
  },
  approveTool: async () => true,
  renderMarkdown() {},
};

(async () => {
  const cfg = loadConfig();
  setWorkspace(WS);
  console.log(`=== REAL TASK RUNNER — ws: ${WS} ===`);
  console.log(`flags: goalAnchorV2=${cfg.goalAnchorV2} objectiveGuard=${cfg.objectiveGuard} | ctxOverride=${cfg.ctxTokensOverride ?? "none"} | model=${path.basename(cfg.model)} | watchdog=${TIMEOUT_MS / 1000}s`);
  // مهام متعددة في نفس الجلسة: افصل بـ "|||" — نفس الـ Agent (نفس history
  // والمرساة والحارس)، turn واحد لكل مهمة — هذا هو اختبار goalAnchorV2 الحقيقي.
  const TASKS = TASK.split("|||").map((t) => t.trim()).filter(Boolean);
  const agent = new Agent(cfg, ui);
  const perTask = [];
  let taskNo = 0;
  for (const taskText of TASKS) {
    taskNo++;
    turnStartAt = Date.now();
    const taskTag = TASKS.length > 1 ? `T${taskNo}` : "T1";
    const warnsBefore = ui.warns.length;
    const ledgerBefore = agent.getTaskLedger().length;
    const anchorBefore = agent.goalAnchorState ? JSON.stringify(agent.goalAnchorState) : null;
    const ac = new AbortController();
    const watchdog = setTimeout(() => {
      console.error(`WATCHDOG: ${TIMEOUT_MS / 1000}s elapsed — aborting (loop protection)`);
      ac.abort();
    }, TIMEOUT_MS);
    const t0 = Date.now();
    try {
      await agent.run(taskText, ac.signal);
    } catch (e) {
      console.error("RUN ERROR:", (e && e.message) || e);
    } finally {
      clearTimeout(watchdog);
    }
    // جولة الأخيرة
    const lastDur = Date.now() - roundStartAt;
    timeline.push({ task: taskTag, round: roundNo, ms: lastDur, tools: currentRoundTools, slow: lastDur > SLOW_ROUND_MS });
    console.log(`[t+${((Date.now() - turnStartAt) / 1000).toFixed(1)}s] ${taskTag} round ${roundNo} (final): ${(lastDur / 1000).toFixed(1)}s`);
    const anchorAfter = agent.goalAnchorState ? JSON.stringify(agent.goalAnchorState) : null;
    perTask.push({
      task: taskTag,
      outcome: agent.turnOutcome,
      wallSec: Math.round((Date.now() - t0) / 1000),
      roundsInTask: timeline.filter((r) => r.task === taskTag).length,
      guardWarns: ui.warns.slice(warnsBefore).filter((w) => w.includes("objective guard")).length,
      ledgerEntry: agent.getTaskLedger().slice(ledgerBefore)[0] ?? null,
      anchorRotated: anchorBefore !== anchorAfter,
      anchorAfter,
      outcomeBasis: `lastGreenVerificationStep=${agent.lastGreenVerificationStep} editsAfterLastGreen=${agent.editsAfterLastGreen}`,
    });
  }
  const wallSecTotal = perTask.reduce((s, t) => s + t.wallSec, 0);
  const slowRounds = timeline.filter((r) => r.slow);
  console.log("\n=== RESULT ===");
  for (const t of perTask) console.log(`${t.task}: outcome=${t.outcome} | wall=${t.wallSec}s | rounds=${t.roundsInTask} | guardWarns=${t.guardWarns} | anchorRotated=${t.anchorRotated}`);
  console.log(`TOTAL: wall=${wallSecTotal}s | rounds=${roundNo} | slow rounds(>90s): ${slowRounds.length} | guard warns: ${ui.warns.filter((w) => w.includes("objective guard")).length}/${ui.warns.length}`);
  console.log(`guard ledger: ${JSON.stringify(agent.getTaskLedger())}`);
  console.log(`anchor state: ${agent.goalAnchorState ? JSON.stringify(agent.goalAnchorState) : "(legacy)"}`);
  console.log(`tier2 compaction active: ${agent.compactSummary ? "YES — " + agent.compactSummary.text.replace(/\n/g, " | ").slice(0, 200) : "no"}`);
  console.log(`token budget: ctxOverride=${cfg.ctxTokensOverride ?? "none"} serverCtx=${agent.serverCtxTokens ?? "unknown"} tokCorrection=${agent.tokCorrection}`);
  fs.writeFileSync(path.join(__dirname, "evals", "results", `real-task-${Date.now()}.json`),
    JSON.stringify({ ws: WS, tasks: TASKS.map((t) => t.slice(0, 200)), perTask, wallSecTotal, rounds: roundNo, timeline, warns: ui.warns, ledger: agent.getTaskLedger() }, null, 2));
})().catch((e) => { console.error("FATAL:", (e && e.stack) || e); process.exit(1); });
