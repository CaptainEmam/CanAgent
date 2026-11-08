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

  console.log(fail === 0 ? `\nPLAN MODE TESTS: ${pass} PASS / 0 FAIL` : `\nPLAN MODE TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });
