/* Wave 1 Harness Hardening Tests (P0-1, P0-2A, P1-3A, P1-3B):
 *  - P0-1: run_tests refuses silent full-suite fallback on missing paths, honors
 *          explicit test path even with full:true, preserves small-repo source-file
 *          fallback, and uses scale-aware headers for large/python-runtests suites.
 *  - P0-2A: write-permission plugin tools (e.g. xlsx_create, pdf_merge) register
 *           disk outputs in sessionFiles, and matching read-back inspection tools
 *           verify them so the Task Plan reaches completed cleanly without deadlocks.
 *  - P1-3A: lintWindowsCommandWith rejects /dev/null and Unix find -name/-type
 *           unconditionally without affecting Windows find/findstr or quoted strings.
 *  - P1-3B: hasStreamRepetitionLoop & hasContentRepetitionLoop catch Unicode
 *           variation-selector (\uFE0F) / zero-width degeneration with zero false positives.
 * Author: CanAgent
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TOOLS, lintWindowsCommandWith } = require("../dist/tools/index.js");
const { hasStreamRepetitionLoop, hasContentRepetitionLoop } = require("../dist/providers/openai.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
const assert = (cond, msg) => {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
};

const T = Object.fromEntries(TOOLS.map((t) => [t.spec.name, t]));

async function testP13A_WindowsLint() {
  if (process.platform !== "win32") {
    pass++;
    console.log("PASS  P1-3A: non-win32 skip");
    return;
  }
  const YES = () => true;
  assert(lintWindowsCommandWith(YES, "git log 2>/dev/null") !== null, "P1-3A: 2>/dev/null rejected even when Unix tools on PATH");
  assert(lintWindowsCommandWith(YES, "echo hi >/dev/null") !== null, "P1-3A: >/dev/null rejected unconditionally");
  assert(lintWindowsCommandWith(YES, 'find /sympy -name "lambdify.py"') !== null, "P1-3A: Unix find -name rejected unconditionally");
  assert(lintWindowsCommandWith(YES, "cd /d C:\\work && find . -type f") !== null, "P1-3A: chained Unix find -type rejected");
  assert(lintWindowsCommandWith(YES, 'find /i "needle" app.py') === null, "P1-3A: native Windows find /i stays allowed");
  assert(lintWindowsCommandWith(YES, 'dir /s /b | findstr /i "window"') === null, "P1-3A: native Windows findstr stays allowed");
  assert(lintWindowsCommandWith(YES, 'echo "2>/dev/null find . -name foo"') === null, "P1-3A: quoted text never false-trips");
}

async function testP13B_InvisibleStutter() {
  const degenArabic = "مراجعة الـ Review" + "\uFE0F".repeat(25);
  assert(hasStreamRepetitionLoop(degenArabic) === true, "P1-3B: hasStreamRepetitionLoop catches Arabic + \\uFE0F×25");
  assert(hasContentRepetitionLoop(degenArabic) === true, "P1-3B: hasContentRepetitionLoop catches Arabic + \\uFE0F×25");
  const degenZw = "output: " + "\u200B".repeat(24) + "x".repeat(20);
  assert(hasContentRepetitionLoop(degenZw) === true, "P1-3B: zero-width space repetition caught");
  const cleanArabic = [
    "✅ تم قراءة ملف البيانات الأول بنجاح.",
    "⚠️ تنبيه: يوجد صف يحتاج مراجعة في العمود الثاني.",
    "🛠️ تم تحديث الحسابات وحفظ الملف النهائي.",
    "🎉 جميع الفحوصات مكتملة والنتائج مطابقة للمطلوب.",
  ].join("\n");
  assert(hasStreamRepetitionLoop(cleanArabic) === false, "P1-3B: normal Arabic + emojis has zero false positive (stream)");
  assert(hasContentRepetitionLoop(cleanArabic) === false, "P1-3B: normal Arabic + emojis has zero false positive (content)");
}

async function testP01_RunTests() {
  // 1) Large python-runtests repo (Django-like)
  const djWs = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-w1-dj-"));
  try {
    fs.mkdirSync(path.join(djWs, "tests", "bulk_create"), { recursive: true });
    fs.mkdirSync(path.join(djWs, "django", "db"), { recursive: true });
    // Minimal stub runtests.py that prints its argv so we verify the exact command executed
    fs.writeFileSync(
      path.join(djWs, "tests", "runtests.py"),
      "import sys; print('ARGV:', ' '.join(sys.argv[1:]))\n",
      "utf8",
    );
    fs.writeFileSync(path.join(djWs, "tests", "bulk_create", "tests.py"), "# stub\n", "utf8");
    fs.writeFileSync(path.join(djWs, "django", "db", "query.py"), "x = 1\n", "utf8");
    const ctx = { cwd: djWs, approve: async () => true, status() {} };

    // (a) Non-existent path -> immediate ToolError (no silent full-suite run!)
    let err1 = "";
    try {
      await T.run_tests.run({ path: "django/tests/prefetch_related" }, ctx);
    } catch (e) {
      err1 = e.message;
    }
    assert(err1.includes("Test path not found"), "P0-1a: missing test path throws ToolError instead of full-suite fallback");

    // (b) Explicit test dir + full:true -> still targets ONLY that test dir!
    const r2 = await T.run_tests.run({ path: "tests/bulk_create", full: true }, ctx);
    assert(
      r2.output.includes("ARGV: --parallel 1 bulk_create") && !r2.output.includes("or full: true"),
      "P0-1b: explicit test dir with full:true targets ONLY bulk_create and uses large-suite header",
    );

    // (c) Existing source file with no conventional match in large repo -> refuses full-repo fallback
    let err3 = "";
    try {
      await T.run_tests.run({ path: "django/db/query.py" }, ctx);
    } catch (e) {
      err3 = e.message;
    }
    assert(err3.includes("No conventional test file matched"), "P0-1c: unmatched source file in large suite refuses silent full-repo fallback");
  } finally {
    try { fs.rmSync(djWs, { recursive: true, force: true }); } catch {}
  }

  // 2) Small pytest repo -> unmatched source file STILL falls back cleanly to full suite
  const smWs = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-w1-sm-"));
  try {
    fs.mkdirSync(path.join(smWs, "shop"), { recursive: true });
    fs.mkdirSync(path.join(smWs, "tests"), { recursive: true });
    fs.writeFileSync(path.join(smWs, "pytest.ini"), "[pytest]\n", "utf8");
    fs.writeFileSync(path.join(smWs, "shop", "pricing.py"), "def f(): return 1\n", "utf8");
    fs.writeFileSync(path.join(smWs, "tests", "test_all.py"), "def test_ok(): assert True\n", "utf8");
    const ctx = { cwd: smWs, approve: async () => true, status() {} };
    const r4 = await T.run_tests.run({ path: "shop/pricing.py" }, ctx);
    assert(/1 passed|passed/.test(r4.output), "P0-1d: small repo source-file fallback still runs pytest cleanly");
  } finally {
    try { fs.rmSync(smWs, { recursive: true, force: true }); } catch {}
  }
}

async function testP02A_PluginArtifactLedger() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-w1-plug-"));
  try {
    fs.mkdirSync(path.join(ws, "data"), { recursive: true });
    setWorkspace(ws);
    const ui = {
      warns: [],
      statuses: [],
      assistantStreamStart() { return { onDelta() {}, end() {} }; },
      toolStarted() {},
      toolStatus(m) { this.statuses.push(String(m)); },
      toolDone() {},
      toolError() {},
      warn(m) { this.warns.push(String(m)); },
      async approveTool() { return true; },
    };
    const cfg = {
      baseURL: "http://127.0.0.1:1/v1",
      apiKey: "test",
      model: "mock-model",
      nativeTools: true,
      maxIterations: 10,
      workspace: ws,
      autoSession: false,
      telemetry: false,
      permissions: { bash: "allow", write: "allow", edit: "allow" },
    };
    const agent = new Agent(cfg, ui);
    // Register mock write-permission plugin tool + matching read-back inspection tool
    agent.tools.set("xlsx_create", {
      spec: { name: "xlsx_create", description: "create xlsx", parameters: { out: "out" }, needsPermission: "write" },
      run: async (args, ctx) => {
        const p = path.resolve(ctx.cwd, String(args.out));
        fs.writeFileSync(p, "MOCK-XLSX-BYTES", "utf8");
        return { output: `Created ${args.out} (1 sheet, 2 rows)` };
      },
    });
    agent.tools.set("xlsx_read", {
      spec: { name: "xlsx_read", description: "read xlsx", parameters: { path: "path" } },
      run: async (args) => ({ output: `Sheet Summary: Region | Total\nCairo | 100` }),
    });

    // Scripted turns:
    // 1) plan data/summary.xlsx: pending + call xlsx_create
    // 2) verify via xlsx_read(data/summary.xlsx)
    // 3) final summary -> must succeed cleanly with turnOutcome === "completed" and 0 gate blocks
    let step = 0;
    const scripted = [
      {
        content: "",
        toolCalls: [
          { id: "c1", name: "plan", args: { objective: "Build summary.xlsx", files: "data/summary.xlsx: pending", next_step: "Create summary.xlsx" } },
          { id: "c2", name: "xlsx_create", args: { out: "data/summary.xlsx" } },
        ],
      },
      {
        content: "",
        toolCalls: [
          { id: "c3", name: "xlsx_read", args: { path: "data/summary.xlsx" } },
        ],
      },
      {
        content: "Done: created and verified data/summary.xlsx.",
        toolCalls: [],
      },
    ];
    agent.provider = {
      chatTools: async () => scripted[Math.min(step++, scripted.length - 1)],
      chatAuto: async () => ({ content: "Done.", toolCalls: [] }),
    };

    await agent.run("Create data/summary.xlsx and verify it.");
    assert(agent.turnOutcome === "completed", `P0-2A: plugin artifact task completes cleanly (got ${agent.turnOutcome})`);
    assert(step === 3, `P0-2A: zero Task Plan Completion Gate nudges/deadlocks (steps=${step})`);
    assert(
      agent.taskState && /data\/summary\.xlsx:\s*done/i.test(agent.taskState.files),
      `P0-2A: plan auto-promoted data/summary.xlsx to done (files=${agent.taskState && agent.taskState.files})`,
    );
  } finally {
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }
}

(async () => {
  await testP13A_WindowsLint();
  await testP13B_InvisibleStutter();
  await testP01_RunTests();
  await testP02A_PluginArtifactLedger();
  console.log(`\nwave1-harness-hardening: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("TEST CRASH:", e.stack);
  process.exit(1);
});
