/* ROADMAP 1.5 — PLAN MODE: read-only enforcement (writes/edits/pyrun blocked
 * with an honest redirect, bash always asks, plan tool + reads stay free). */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setWorkspace } = require("../dist/runtime.js");
const { Agent } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkUi = () => ({
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); },
  approveCalls: 0, approve: () => true,
  approveTool: async function () { this.approveCalls++; return this.approve(); },
  renderMarkdown() {},
});
const cfg = { model: "koboldcpp/gpt-oss-20b-F16", baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 6, nativeTools: false, contextCharLimit: 200_000, permissions: { bash: "allow", write: "allow", edit: "allow" } };
const call = (name, args) => ({ content: `<mtool>\n${JSON.stringify({ name, args })}\n</mtool>`, finishReason: "stop" });

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pm-"));
  setWorkspace(cwd);
  fs.writeFileSync(path.join(cwd, "app.py"), "x = 1\n", "utf8");

  // (a) build mode default: write executes (regression guard)
  {
    const ui = mkUi();
    const g = new Agent({ ...cfg }, ui);
    assert(g.mode === "build", "planmode: default mode is build");
    let r = 0;
    g.provider = { chatAuto: async () => { r++; return r === 1 ? call("write", { path: "build-ok.txt", content: "hi" }) : { content: "done", finishReason: "stop" }; } };
    await g.run("write a file");
    assert(fs.existsSync(path.join(cwd, "build-ok.txt")), "planmode: build mode — write executes normally");
  }

  // (b) plan mode: write/edit blocked with redirect, plan tool + read free,
  //     and the DISK proves nothing was touched
  {
    const ui = mkUi();
    const g = new Agent({ ...cfg }, ui);
    g.setMode("plan");
    let r = 0;
    const seq = [
      call("write", { path: "pm-blocked.txt", content: "hi" }),
      call("edit", { path: "app.py", oldString: "x = 1", newString: "x = 2" }),
      call("plan", { objective: "explore the app", files: "app.py: present", next_step: "analyze the code", open_issue: "" }),
      call("read", { path: "app.py" }),
      { content: "خطة جاهزة.", finishReason: "stop" },
    ];
    g.provider = { chatAuto: async () => seq[r++] ?? { content: "خطة جاهزة.", finishReason: "stop" } };
    await g.run("analyze the project");
    const h = g.visibleMessages();
    assert(h.some((m) => m.content.includes("PLAN MODE (read-only)") && m.content.includes('"write"')), "planmode: write blocked with redirect");
    assert(h.some((m) => m.content.includes("PLAN MODE (read-only)") && m.content.includes('"edit"')), "planmode: edit blocked");
    assert(!fs.existsSync(path.join(cwd, "pm-blocked.txt")), "planmode: blocked write never touched the disk");
    assert(fs.readFileSync(path.join(cwd, "app.py"), "utf8") === "x = 1\n", "planmode: blocked edit never touched the disk");
    assert(g.taskState !== null && g.taskState.nextStep === "analyze the code", "planmode: plan tool still works in plan mode");
    assert(h.some((m) => m.content.includes("x = 1")), "planmode: read stays free");
    assert(ui.approveCalls === 0, "planmode: no approvals burned by blocked calls");
  }

  // (c) plan mode: bash always ASKS (even with permissions.bash=allow)
  {
    const ui = mkUi();
    ui.approve = () => false; // user denies → honest block
    const g = new Agent({ ...cfg }, ui);
    g.setMode("plan");
    let r = 0;
    const seq = [
      call("bash", { command: "echo hello" }),
      { content: "مانفذتش حاجة.", finishReason: "stop" },
    ];
    g.provider = { chatAuto: async () => seq[r++] ?? { content: "تمام.", finishReason: "stop" } };
    await g.run("run a command");
    assert(ui.approveCalls === 1, "planmode: bash asked for approval despite allow config");
    assert(g.visibleMessages().some((m) => m.content.includes("DENIED")), "planmode: user denial respected");
  }

  // (d) system prompt announces PLAN MODE (and stays quiet in build)
  {
    const g = new Agent({ ...cfg }, mkUi());
    g.setMode("plan");
    g.resetHistory();
    assert(g.history[0].content.includes("# MODE: PLAN (READ-ONLY)"), "planmode: system prompt announces the mode");
    g.setMode("build");
    g.resetHistory();
    assert(!g.history[0].content.includes("# MODE: PLAN (READ-ONLY)"), "planmode: build mode has no plan section");
  }

  // (e) native toolSchemas() hides mutating tools in Plan Mode and restores them in Build Mode
  {
    const g = new Agent({ ...cfg, nativeTools: true }, mkUi());
    const buildNames = g.toolSchemas().map((s) => s.function.name);
    assert(buildNames.includes("write") && buildNames.includes("edit"), "planmode: build mode exposes write/edit in toolSchemas");
    g.setMode("plan");
    const planNames = g.toolSchemas().map((s) => s.function.name);
    assert(!planNames.includes("write") && !planNames.includes("edit") && !planNames.includes("pyrun") && !planNames.includes("spawn_workers"), "planmode: plan mode omits mutating tools from toolSchemas");
    assert(planNames.includes("read") && planNames.includes("plan") && planNames.includes("walk") && planNames.includes("bash"), "planmode: plan mode keeps read/plan/walk/bash in toolSchemas");
    g.setMode("build");
    const restoredNames = g.toolSchemas().map((s) => s.function.name);
    assert(restoredNames.includes("write") && restoredNames.includes("edit"), "planmode: switching back to build restores write/edit in toolSchemas");
  }

  // (f) Workspace-88 RCA regression: truncated write + blocked write + multiple plan rounds +
  //     Arabic final plan reply must NEVER trigger CUT OFF error, ANALYSIS PARALYSIS,
  //     verification/advisory/refusal nudges, or turnOutcome="unverified"
  {
    const ui = mkUi();
    const g = new Agent({ ...cfg, maxIterations: 15, nativeTools: true, supervisorGuards: true }, ui);
    g.setMode("plan");
    let r = 0;
    const nativeSeq = [
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c1", name: "walk", args: { depth: 2 } }] },
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c2", name: "plan", args: { objective: "صفحة CanAgent", files: "index.html: pending\nstyles.css: pending\napp.js: pending", next_step: "تصميم الأقسام" } }] },
      // Truncated write attempt in Plan Mode — Plan Mode Gate MUST intercept BEFORE __truncated
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c3", name: "write", args: { __truncated: true, __rawChars: 12000, path: "index.html" } }] },
      // Normal blocked write attempt in Plan Mode — must NOT flip touchedCode/pendingVerification
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c4", name: "write", args: { path: "index.html", content: "<h1>hi</h1>" } }] },
      // Three consecutive plan updates — must update lastToolRound and NEVER fire ANALYSIS PARALYSIS
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c5", name: "plan", args: { next_step: "تفصيل CSS" } }] },
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c6", name: "plan", args: { next_step: "تفصيل JS" } }] },
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c7", name: "plan", args: { next_step: "تقديم الخطة النهائية" } }] },
      // Final Arabic plan reply mentioning inability to write in plan mode (must NOT trip refusal/verification/advisory)
      { content: "# ملخص الخطة النهائية — صفحة CanAgent الاحترافية\n\nأنا في وضع التخطيط (PLAN READ-ONLY) ولا يمكنني إنشاء الملفات. يرجى التحويل إلى وضع البناء (Build Mode) للبدء في كتابة index.html و styles.css و app.js.", finishReason: "stop", toolCalls: [] },
    ];
    const providerFn = async (_msgs, schemas) => {
      // Every round's tools schema in Plan Mode must omit write/edit
      const names = (schemas || []).map((s) => s.function.name);
      if (names.includes("write") || names.includes("edit")) {
        throw new Error("write/edit leaked into Plan Mode toolSchemas");
      }
      return nativeSeq[r++] ?? { content: "خطة نهائية جاهزة.", finishReason: "stop", toolCalls: [] };
    };
    g.provider = { chatToolsStream: providerFn, chatTools: providerFn, chatAuto: providerFn };
    await g.run("عاوز اعمل صفحة ويب للوكيل CanAgent بس صفحه تكون إبداعيه واحترافيه تخطف الانظار وتليق بالوكيل وتكون كاملة الاقسام");
    const allMsgs = g.history.map((m) => String(m.content || "")).join("\n---\n");
    assert(g.turnOutcome === "completed", `planmode RCA: turnOutcome is completed (got ${g.turnOutcome})`);
    assert(r === nativeSeq.length, `planmode RCA: ended cleanly right after final plan reply with zero extra nudge rounds (rounds=${r}, expected=${nativeSeq.length})`);
    assert(!allMsgs.includes("CUT OFF mid-string"), "planmode RCA: truncated write blocked by Plan Gate before truncation error");
    assert(!allMsgs.includes("ANALYSIS PARALYSIS"), "planmode RCA: ANALYSIS PARALYSIS never fired in Plan Mode");
    assert(!allMsgs.includes("[verification required]"), "planmode RCA: verification nudge never fired in Plan Mode");
    assert(!allMsgs.includes("[action required]"), "planmode RCA: advisory nudge never fired in Plan Mode");
    assert(!allMsgs.includes("[continue challenge]"), "planmode RCA: refusal challenge never fired in Plan Mode");
    assert(!fs.existsSync(path.join(cwd, "index.html")), "planmode RCA: zero files created on disk");
  }

  // (g) Plan Mode blocks mutating bash redirections & destructive commands WITHOUT touching disk or burning approvals
  {
    const ui = mkUi();
    const g = new Agent({ ...cfg, maxIterations: 8, nativeTools: true }, ui);
    g.setMode("plan");
    fs.writeFileSync(path.join(cwd, "precious.html"), "<h1>keep me</h1>\n", "utf8");
    let r = 0;
    const seq = [
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "b1", name: "bash", args: { command: `type nul > ${path.join(cwd, "precious.html")}` } }] },
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "b2", name: "bash", args: { command: `echo ^<!DOCTYPE html^> > ${path.join(cwd, "precious.html")}` } }] },
      { content: "", finishReason: "tool_calls", toolCalls: [{ id: "b3", name: "bash", args: { command: `del ${path.join(cwd, "precious.html")}` } }] },
      { content: "خطة جاهزة بدون تعديل أي ملف.", finishReason: "stop", toolCalls: [] },
    ];
    const pfn = async () => seq[r++] ?? { content: "خطة.", finishReason: "stop", toolCalls: [] };
    g.provider = { chatToolsStream: pfn, chatTools: pfn, chatAuto: pfn };
    await g.run("plan a redesign of precious.html");
    assert(fs.readFileSync(path.join(cwd, "precious.html"), "utf8") === "<h1>keep me</h1>\n", "planmode: mutating bash redirection/del NEVER wiped precious.html");
    assert(ui.approveCalls === 0, "planmode: mutating bash blocked before approval prompt");
    assert(g.turnOutcome === "completed", "planmode: turn still finishes cleanly after blocked mutating bash");
  }

  // (h) ReadSpiralGuard in Plan Mode nudges to present plan (never demands edits) + read refusal never trips failure sig
  {
    const { ReadSpiralGuard, PLAN_MODE_DISCOVERY_SPIRAL_FEEDBACK } = require("../dist/agent/guards.js");
    const { roundHasFailureSig, currentRoundFailedSig } = require("../dist/agent/evidence.js");
    const rs = new ReadSpiralGuard();
    let v = null;
    for (let i = 0; i < 8; i++) {
      v = rs.observe({ toolNames: ["read"], touchedCode: false, verifiedGreen: false, inPlanMode: true });
    }
    assert(v && v.inject === PLAN_MODE_DISCOVERY_SPIRAL_FEEDBACK, "planmode: ReadSpiralGuard emits Plan-Mode present-plan nudge at 8 reads");
    const readRefusal = "ERROR: REFUSED: index.html is 1791 lines. Use grep FIRST to find the exact line numbers you need, then read ONE targeted offset/limit window (ast_read only supports Python/JS/TS). To read the entire file anyway, pass allow_full: true.";
    assert(!roundHasFailureSig([readRefusal]) && !currentRoundFailedSig([readRefusal]), "read size-refusal does NOT poison roundHasFailureSig or currentRoundFailedSig");
  }

  console.log(fail === 0 ? `\nPLAN MODE TESTS: ${pass} PASS / 0 FAIL` : `\nPLAN MODE TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });
