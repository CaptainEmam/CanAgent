/* P0 GUI/Desktop Session RCA regression suite (2026-11-30):
 * Pins every Batch-1 (P0) root-cause fix:
 *  1) Churn guard: computer_tree/computer_screenshot/browser_tabs(list) exempt;
 *     interactive UI actions get cap=6 + UI-specific redirect + excluded from
 *     allFailed (no false STOP EDITING) and update lastToolRound (no false
 *     ANALYSIS PARALYSIS).
 *  2) Verification ledger: review + computer/browser observation tools keep
 *     active failure state (isReadOnlyRound).
 *  3) DPI awareness: psScreenshot physical bounds match UIA RootElement bounds
 *     on scaled Windows displays.
 *  4) Narration Guard + Zero-Tool honest outcome: short run/test imperatives
 *     (EN & AR) cannot end "completed" with 0 tools and never pollute
 *     GoalAnchor COMPLETED TASKS, while questions stay pure chat.
 *  5) Reviewer ISSUES FOUND unlocks FILE LOCKED so fixes aren't blocked; PASS
 *     keeps phantom-polish protection intact.
 *  6) errorHintFor word boundaries: PowerShell TypeNotFound never triggers
 *     the ENOTFOUND network-unavailable hint.
 *  7) formatKillExit killedByTimeout: tree-kill timeout reports TOOL TIMEOUT
 *     even when Windows taskkill exits with code 1 and null signal.
 *  8) sysprobe: surfaces interactive desktop session inside ≤7 compact lines. */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { Agent } = require("../dist/agent/agent.js");
const { reconcileRoundOutcome } = require("../dist/agent/verification-ledger.js");
const { errorHintFor, formatKillExit } = require("../dist/tools/index.js");
const { probeSystemEnv, formatSysEnv } = require("../dist/sysprobe.js");
const { psScreenshot } = require("../dist/plugins/desktop/ps.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const mkUi = () => ({
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); },
  approveTool: async () => true, renderMarkdown() {},
});

const baseCfg = {
  model: "local/qwen3.6",
  baseURL: "http://127.0.0.1:9999",
  apiKey: "",
  maxIterations: 15,
  nativeTools: false,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  goalAnchorV2: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", computer: "allow", browser: "allow" },
};

(async () => {
  // ── 1a) Observation tools (computer_tree / computer_screenshot / browser_tabs list) never churn-blocked
  {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg }, ui);
    let treeCalls = 0, shotCalls = 0, tabCalls = 0;
    g.tools.set("computer_tree", {
      spec: { name: "computer_tree", description: "tree", parameters: {} },
      run: async () => { treeCalls++; return { output: `WINDOW [App] #${treeCalls}` }; },
    });
    g.tools.set("computer_screenshot", {
      spec: { name: "computer_screenshot", description: "shot", parameters: {} },
      run: async () => { shotCalls++; return { output: `screenshot saved: shot-${shotCalls}.png (2560x1600px)` }; },
    });
    g.tools.set("browser_tabs", {
      spec: { name: "browser_tabs", description: "tabs", parameters: {} },
      run: async () => { tabCalls++; return { output: `[0] Tab ${tabCalls}` }; },
    });
    const script = [
      '<mtool>{"name":"computer_tree","args":{}}</mtool>',
      '<mtool>{"name":"computer_tree","args":{}}</mtool>',
      '<mtool>{"name":"computer_tree","args":{}}</mtool>',
      '<mtool>{"name":"computer_tree","args":{}}</mtool>',
      '<mtool>{"name":"computer_screenshot","args":{}}</mtool>',
      '<mtool>{"name":"computer_screenshot","args":{}}</mtool>',
      '<mtool>{"name":"computer_screenshot","args":{}}</mtool>',
      '<mtool>{"name":"browser_tabs","args":{"action":"list"}}</mtool>',
      '<mtool>{"name":"browser_tabs","args":{"action":"list"}}</mtool>',
      '<mtool>{"name":"browser_tabs","args":{"action":"list"}}</mtool>',
      "Observed UI cleanly.",
    ];
    let i = 0;
    g.provider = { chatAuto: async (_m, onD) => { const t = script[Math.min(i++, script.length - 1)]; onD(t); return { content: t, finishReason: "stop" }; } };
    await g.run("inspect the running desktop app");
    assert(treeCalls === 4, `p0-1a: computer_tree ran all 4 times without churn block (got ${treeCalls})`);
    assert(shotCalls === 3, `p0-1a: computer_screenshot ran all 3 times without churn block (got ${shotCalls})`);
    assert(tabCalls === 3, `p0-1a: browser_tabs(list) ran all 3 times without churn block (got ${tabCalls})`);
  }

  // ── 1b) Interactive UI clicks get cap=6, UI-specific message, no STOP EDITING / ANALYSIS PARALYSIS
  {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg, maxIterations: 14 }, ui);
    let clicks = 0;
    g.tools.set("computer_click", {
      spec: { name: "computer_click", description: "click", parameters: {} },
      run: async () => { clicks++; return { output: "clicked left at (500,500)" }; },
    });
    const clickCall = '<mtool>{"name":"computer_click","args":{"x":500,"y":500}}</mtool>';
    // 6 allowed + 5 blocked attempts → must NOT fire STOP EDITING or ANALYSIS PARALYSIS
    const script = [
      clickCall, clickCall, clickCall, clickCall, clickCall, clickCall,
      clickCall, clickCall, clickCall, clickCall, clickCall,
      "Stopped clicking.",
    ];
    let i = 0;
    g.provider = { chatAuto: async (_m, onD) => { const t = script[Math.min(i++, script.length - 1)]; onD(t); return { content: t, finishReason: "stop" }; } };
    await g.run("click the app button");
    const msgs = g.visibleMessages().map((m) => m.content).join("\n");
    assert(clicks === 6, `p0-1b: computer_click allowed up to 6 identical calls (got ${clicks})`);
    assert(msgs.includes("already ran successfully 6 times"), "p0-1b: 7th identical click blocked at cap=6");
    assert(msgs.includes("Repeating the same UI action"), "p0-1b: UI-specific redirect message (not pip/write-code)");
    assert(!msgs.includes("write the code files, run the tests"), "p0-1b: misleading pip/write-code hint absent for UI tools");
    assert(!msgs.includes("STOP EDITING."), "p0-1b: dup-blocked UI calls do NOT falsely trigger STOP EDITING");
    assert(!msgs.includes("ANALYSIS PARALYSIS"), "p0-1b: dup-blocked UI calls do NOT falsely trigger ANALYSIS PARALYSIS");
  }

  // ── 2) Verification ledger: read-only observation & review hold active failure state
  for (const name of ["review", "computer_tree", "computer_screenshot", "browser_snapshot", "browser_screenshot"]) {
    const st = { lastRoundHadError: false, hadPriorFailure: true, pendingVerification: true };
    reconcileRoundOutcome(st, {
      roundCalls: [{ name, args: {} }],
      roundOutputs: ["ok"],
      currentRoundFailed: false,
    });
    assert(st.lastRoundHadError === true && st.hadPriorFailure === true, `p0-2: ${name} preserves active failure state`);
  }

  // ── 3) DPI awareness: EnableDpiAwareness aligns VirtualScreen & UIA RootElement on Windows
  if (process.platform === "win32") {
    const psSrc = fs.readFileSync(path.join(__dirname, "..", "src", "plugins", "desktop", "ps.ts"), "utf8");
    assert(psSrc.includes("[CuaNative]::EnableDpiAwareness()"), "p0-3a: ps.ts BOOT enables Per-Monitor-V2 DPI awareness");
    assert(psSrc.includes("[CuaDpiOnce]::Enable()"), "p0-3b: psTree enables Per-Monitor-V2 DPI awareness");
    const dpiProbe = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class DpiP0 { [DllImport(\"user32.dll\")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v); }'; [void][DpiP0]::SetProcessDpiAwarenessContext([IntPtr](-4)); Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient; $v=[System.Windows.Forms.SystemInformation]::VirtualScreen; $u=[System.Windows.Automation.AutomationElement]::RootElement.Current.BoundingRectangle; Write-Output (''+$v.Width+'x'+$v.Height+'|'+[int]$u.Width+'x'+[int]$u.Height)",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 15_000 },
    ).trim();
    const [vsDims, uiaDims] = dpiProbe.split("|");
    assert(vsDims && vsDims === uiaDims, `p0-3c: DPI-aware VirtualScreen (${vsDims}) matches UIA RootElement (${uiaDims})`);
  } else {
    assert(true, "p0-3: skipped on non-win32");
  }

  // ── 4) Narration Guard + Zero-Tool honest outcome + GoalAnchor non-pollution
  {
    // (a) Short EN run/test imperative (exact 88-char QR session prompt) with 0 tools
    const ui = mkUi();
    const g = new Agent({ ...baseCfg }, ui);
    const replies = [
      "The app runs correctly when launched directly via `python main.py`.",
      "Yes, it works properly without running anything.",
      "Everything is fine.",
    ];
    let i = 0;
    g.provider = { chatAuto: async (_m, onD) => { const t = replies[Math.min(i++, replies.length - 1)]; onD(t); return { content: t, finishReason: "stop" }; } };
    await g.run("run the app and make DOM test for it and ensure that everything working without any bugs");
    assert(ui.warns.some((w) => w.includes("narration without action")), "p0-4a: 88-char run/test prompt triggers Narration Guard");
    assert(g.turnOutcome === "unverified", `p0-4a: zero-tool run/test turn ends 'unverified' (got ${g.turnOutcome})`);

    // On next turn, GoalAnchor must place the unverified task in unfinished, NOT completed
    g.provider = { chatAuto: async (_m, onD) => { const t = "Here is the explanation."; onD(t); return { content: t, finishReason: "stop" }; } };
    await g.run("explain how the app works?");
    const ga = g.getGoalAnchorState();
    assert(ga.completed.length === 0 && ga.unfinished.length === 1, `p0-4b: unverified zero-tool task archived in unfinished, not completed (${JSON.stringify(ga)})`);
    assert(g.turnOutcome === "completed", `p0-4c: genuine question turn stays 'completed' with 0 tools (got ${g.turnOutcome})`);

    // (d) Short AR run/test imperative with 0 tools
    const uiAr = mkUi();
    const gAr = new Agent({ ...baseCfg }, uiAr);
    gAr.provider = { chatAuto: async (_m, onD) => { const t = "التطبيق يعمل بدون مشاكل."; onD(t); return { content: t, finishReason: "stop" }; } };
    await gAr.run("شغّل التطبيق واختبر الواجهة");
    assert(uiAr.warns.some((w) => w.includes("narration without action")), "p0-4d: Arabic run/test prompt triggers Narration Guard");
    assert(gAr.turnOutcome === "unverified", `p0-4d: Arabic zero-tool run/test turn ends 'unverified' (got ${gAr.turnOutcome})`);

    // (e) Question without `?` ("how to run tests") stays pure chat (0 nudges, completed)
    const uiQ = mkUi();
    const gQ = new Agent({ ...baseCfg }, uiQ);
    gQ.provider = { chatAuto: async (_m, onD) => { const t = "Use npm test."; onD(t); return { content: t, finishReason: "stop" }; } };
    await gQ.run("how to run tests in this repo");
    assert(!uiQ.warns.some((w) => w.includes("narration without action")), "p0-4e: question-starter without '?' does NOT trigger Narration Guard");
    assert(gQ.turnOutcome === "completed", `p0-4e: question-starter without '?' stays 'completed' (got ${gQ.turnOutcome})`);
  }

  // ── 5) Reviewer ISSUES FOUND unlocks FILE LOCKED; PASS keeps lock intact
  {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg, subagents: { mode: "sequential" } }, ui);
    let editCount = 0;
    g.tools.set("write", {
      spec: { name: "write", description: "w", parameters: {} },
      run: async (a) => ({ output: `Created ${a.path} (10 lines)`, meta: { addedLines: 10 } }),
    });
    g.tools.set("edit", {
      spec: { name: "edit", description: "e", parameters: {} },
      run: async (a) => { editCount++; return { output: `Edited ${a.path}: 1 replacement`, meta: { addedLines: 2 } }; },
    });
    g.tools.set("bash", {
      spec: { name: "bash", description: "b", parameters: {} },
      run: async () => ({ output: "stdout:\nRan 1 test — OK\nexit code: 0 (success)" }),
    });
    g.tools.set("review", {
      spec: { name: "review", description: "r", parameters: {} },
      run: async () => ({ output: "## Code Review Verdict\nISSUES FOUND: GUI entry point not instantiated in test_app.py" }),
    });
    const script = [
      '<mtool>{"name":"write","args":{"path":"test_app.py","content":"x=1"}}</mtool>',
      '<mtool>{"name":"bash","args":{"command":"pytest test_app.py"}}</mtool>',
      '<mtool>{"name":"review","args":{"focus":"test_app.py"}}</mtool>',
      '<mtool>{"name":"edit","args":{"path":"test_app.py","oldString":"x=1","newString":"x=2"}}</mtool>',
      '<mtool>{"name":"bash","args":{"command":"pytest test_app.py"}}</mtool>',
      "Fixed Reviewer finding and verified.",
    ];
    let i = 0;
    g.provider = { chatAuto: async (_m, onD) => { const t = script[Math.min(i++, script.length - 1)]; onD(t); return { content: t, finishReason: "stop" }; } };
    await g.run("write test_app.py and review it");
    const allOut = g.visibleMessages().map((m) => m.content).join("\n");
    assert(editCount === 1, `p0-5a: edit after Reviewer ISSUES FOUND executed (got editCount=${editCount})`);
    assert(!allOut.includes("FILE LOCKED"), "p0-5a: Reviewer ISSUES FOUND unlocked FILE LOCKED");

    // Contrast: PASS keeps FILE LOCKED intact
    const ui2 = mkUi();
    const g2 = new Agent({ ...baseCfg, subagents: { mode: "sequential" } }, ui2);
    let editCount2 = 0;
    g2.tools.set("write", g.tools.get("write"));
    g2.tools.set("edit", {
      spec: { name: "edit", description: "e", parameters: {} },
      run: async (a) => { editCount2++; return { output: `Edited ${a.path}: 1 replacement` }; },
    });
    g2.tools.set("bash", g.tools.get("bash"));
    g2.tools.set("review", {
      spec: { name: "review", description: "r", parameters: {} },
      run: async () => ({ output: "## Code Review Verdict\nPASS (no issues found)\n#### 2. No other issues found" }),
    });
    const script2 = [
      '<mtool>{"name":"write","args":{"path":"clean.py","content":"x=1"}}</mtool>',
      '<mtool>{"name":"bash","args":{"command":"pytest clean.py"}}</mtool>',
      '<mtool>{"name":"review","args":{"focus":"clean.py"}}</mtool>',
      '<mtool>{"name":"edit","args":{"path":"clean.py","oldString":"x=1","newString":"x=2"}}</mtool>',
      "Done.",
    ];
    let j = 0;
    g2.provider = { chatAuto: async (_m, onD) => { const t = script2[Math.min(j++, script2.length - 1)]; onD(t); return { content: t, finishReason: "stop" }; } };
    await g2.run("write clean.py");
    const allOut2 = g2.visibleMessages().map((m) => m.content).join("\n");
    assert(editCount2 === 0 && allOut2.includes("FILE LOCKED"), "p0-5b: Reviewer PASS keeps phantom-polish FILE LOCKED intact");
  }

  // ── 6) errorHintFor word boundaries: TypeNotFound must NOT match ENOTFOUND
  {
    const psErr = "Unable to find type [User32+User32].\n+ FullyQualifiedErrorId : TypeNotFound\nexit code: 1 (FAILED)";
    assert(errorHintFor(psErr) === null, `p0-6a: PowerShell TypeNotFound produces no network hint (got: ${errorHintFor(psErr)})`);
    const netErr = "Error: getaddrinfo ENOTFOUND api.example.com";
    const netHint = errorHintFor(netErr);
    assert(Boolean(netHint && netHint.includes("External network")), "p0-6b: real ENOTFOUND still triggers network-unavailable hint");
  }

  // ── 7) formatKillExit killedByTimeout works even with Windows taskkill exit code 1 + null signal
  {
    const msg = formatKillExit(1, null, 60_000, 60_000, false, true);
    assert(msg.includes("killed: TOOL TIMEOUT"), `p0-7a: killedByTimeout=true reports TOOL TIMEOUT on null signal (got: ${msg})`);
    const normalFail = formatKillExit(1, null, 500, 60_000, false, false);
    assert(normalFail === "exit code: 1 (FAILED)", `p0-7b: normal exit 1 unaffected (got: ${normalFail})`);
  }

  // ── 8) sysprobe surfaces desktop line cleanly within ≤7 lines
  {
    const env = await probeSystemEnv(os.tmpdir());
    const formatted = formatSysEnv(env);
    if (process.platform === "win32") {
      assert(typeof env.desktopLine === "string" && env.desktopLine.length > 0, `p0-8a: desktopLine probed on Windows (${env.desktopLine})`);
      assert(formatted.includes("desktop:"), "p0-8b: formatSysEnv displays desktop session");
    } else {
      assert(true, "p0-8a/b: non-win32");
    }
    assert(formatted.split("\n").length <= 7, `p0-8c: formatSysEnv stays compact ≤7 lines (got ${formatted.split("\n").length})`);
  }

  console.log(`\nP0 FIXES SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
