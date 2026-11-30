/* P1 Desktop GUI Automation, Native OCR, Honest Task Plan & Reviewer suite (2026-11-30) */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { Agent } = require("../dist/agent/agent.js");
const { makeComputerTools, teardownLaunchedGuiApps } = require("../dist/plugins/desktop/tools.js");
const { psOcrImage } = require("../dist/plugins/desktop/ps.js");
const { parseTaskPlan } = require("../ui/task-plan.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const mkUi = () => ({
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); },
  planUpdates: [], taskPlanUpdated(s) { this.planUpdates.push({ ...s }); },
  approveTool: async () => true, renderMarkdown() {},
});

const baseCfg = {
  model: "local/qwen3.6",
  baseURL: "http://127.0.0.1:9999",
  apiKey: "",
  maxIterations: 12,
  nativeTools: false,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  goalAnchorV2: true,
  subagents: { mode: "sequential" },
  permissions: { bash: "allow", write: "allow", edit: "allow", computer: "allow", browser: "allow" },
};

(async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-p1-"));
  const prevCwd = getCwd();
  setWorkspace(ws);

  try {
    // ── 1) computer_window security + detached launch + log + teardown + ref click validation
    if (process.platform === "win32") {
      const tools = makeComputerTools({ workspace: () => ws });
      const byName = (n) => tools.find((t) => t.spec.name === n);
      assert(tools.length === 7 && Boolean(byName("computer_window")), `p1-1a: computer plugin registers 7 tools including computer_window (got ${tools.length})`);
      assert(byName("computer_window").spec.needsPermission === "computer", "p1-1b: computer_window gated on computer permission");

      // Stale ref error without mouse movement
      const badRef = await byName("computer_click").run({ ref: 9999 }, { cwd: ws, approve: async () => true });
      assert(badRef.output.startsWith("ERROR:") && badRef.output.includes("unknown or stale ref"), "p1-1c: computer_click rejects unknown ref honestly");

      // bashguard DENY enforced inside computer_window launch (no bypass!)
      let denied = false;
      try {
        await byName("computer_window").run({ action: "launch", command: "format C: /q" }, { cwd: ws, approve: async () => true });
      } catch (err) {
        denied = /disk volumes|filesystems/i.test(String(err));
      }
      assert(denied, "p1-1d: computer_window launch enforces bashguard DENY (zero bypass)");

      // bashguard ASK enforced when requestApproval declines
      const askBlocked = await byName("computer_window").run(
        { action: "launch", command: "taskkill /F /PID 99999" },
        { cwd: ws, approve: async () => true, requestApproval: async () => false },
      );
      assert(askBlocked.output.includes("BLOCKED by safety policy"), "p1-1e: computer_window launch enforces bashguard ASK approval");

      // Early-exit crash captures stderr/stdout log tail immediately
      const crashOut = await byName("computer_window").run(
        { action: "launch", command: "cmd /c \"echo startup-crash-sentinel & exit /b 2\"", wait_ms: 2000 },
        { cwd: ws, approve: async () => true },
      );
      assert(
        crashOut.output.includes("exited early") && crashOut.output.includes("startup-crash-sentinel"),
        `p1-1f: early-exit launch surfaces crash log tail (${crashOut.output.slice(0, 140)})`,
      );

      // Long-running detached launch → log read → clean close via teardown
      const launchOut = await byName("computer_window").run(
        { action: "launch", command: "powershell -NoProfile -Command \"Write-Output 'gui-ready-sentinel'; Start-Sleep -Seconds 30\"", wait_ms: 800 },
        { cwd: ws, approve: async () => true },
      );
      const pidM = /launched pid=(\d+)/.exec(launchOut.output);
      assert(Boolean(pidM), `p1-1g: detached launch returns PID (${launchOut.output.slice(0, 120)})`);
      const logOut = await byName("computer_window").run({ action: "log", pid: pidM ? Number(pidM[1]) : undefined }, { cwd: ws, approve: async () => true });
      assert(logOut.output.includes("gui-ready-sentinel") || logOut.output.includes("log for pid="), `p1-1h: computer_window log reads live output (${logOut.output.slice(0, 120)})`);

      // Refusal on untracked external PID without approval
      const extClose = await byName("computer_window").run(
        { action: "close", pid: 4 },
        { cwd: ws, approve: async () => true, requestApproval: async () => false },
      );
      assert(extClose.output.includes("not launched by CanAgent"), "p1-1i: computer_window close refuses unapproved external PID");

      const tdMsg = await teardownLaunchedGuiApps();
      assert(tdMsg.includes("closed leftover GUI app"), `p1-1j: teardownLaunchedGuiApps closes launched app cleanly (${tdMsg})`);
    } else {
      assert(true, "p1-1: skipped on non-win32");
    }

    // ── 2) Native Windows OCR (psOcrImage) extracts clickable lines + physical centers
    if (process.platform === "win32") {
      const pngPath = path.join(ws, "ocr_sample.png");
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Add-Type -AssemblyName System.Drawing; $b=New-Object System.Drawing.Bitmap 400,140; $g=[System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::White); $f=New-Object System.Drawing.Font 'Segoe UI',22,([System.Drawing.FontStyle]::Bold); $g.DrawString('Generate QR',$f,[System.Drawing.Brushes]::Black,20,18); $g.DrawString('Save PNG',$f,[System.Drawing.Brushes]::Black,20,82); $g.Dispose(); $b.Save('${pngPath.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose()`,
        ],
        { windowsHide: true, timeout: 15_000 },
      );
      const ocrRefs = await psOcrImage(pngPath, 100, 200, 1, 1234);
      const joined = ocrRefs.map((r) => r.name).join(" | ");
      assert(ocrRefs.length >= 2 && /Generate\s*QR/i.test(joined) && /Save\s*PNG/i.test(joined), `p1-2a: native Windows OCR recognizes both UI labels (got: ${joined})`);
      assert(
        ocrRefs.every((r) => r.source === "ocr" && r.x >= 100 && r.y >= 200 && r.w > 10 && r.h > 8),
        "p1-2b: OCR refs map accurately into offset physical screen coordinates",
      );
    } else {
      assert(true, "p1-2: skipped on non-win32");
    }

    // ── 3) Task Plan T1: failed dom_test.ps1 stays test-RED even when python dom_test.py passes!
    {
      const ui = mkUi();
      const g = new Agent({ ...baseCfg, subagents: { mode: "explorer" } }, ui);
      g.tools.set("write", {
        spec: { name: "write", description: "w", parameters: {} },
        run: async (a) => ({ output: `Created ${a.path} (10 lines)`, meta: { addedLines: 10 } }),
      });
      g.tools.set("bash", {
        spec: { name: "bash", description: "b", parameters: {} },
        run: async (a) => {
          if (String(a.command).includes("dom_test.ps1")) {
            return { output: "stdout:\nPassed: 0\nFailed: 8\nSOME TESTS FAILED\nexit code: 1 (FAILED)" };
          }
          return { output: "stdout:\nRan 15 tests in 0.2s\nOK\nexit code: 0 (success)" };
        },
      });
      g.setTaskState({
        objective: "Build QR Studio",
        files: "main.py: created\ndom_test.ps1: pending\ndom_test.py: pending",
        nextStep: "Run DOM tests",
        openIssue: "",
      });
      const script = [
        '<mtool>{"name":"write","args":{"path":"dom_test.ps1","content":"# ps1"}}</mtool>',
        '<mtool>{"name":"bash","args":{"command":"powershell -ExecutionPolicy Bypass -File dom_test.ps1"}}</mtool>',
        '<mtool>{"name":"write","args":{"path":"dom_test.py","content":"# py"}}</mtool>',
        '<mtool>{"name":"bash","args":{"command":"python dom_test.py"}}</mtool>',
        "Finished running tests.",
      ];
      let i = 0;
      g.provider = { chatAuto: async (_m, onD) => { const t = script[Math.min(i++, script.length - 1)]; onD(t); return { content: t, finishReason: "stop" }; } };
      await g.run("write and run dom_test.ps1 and dom_test.py");
      const vm = parseTaskPlan(g.getTaskState(), ws);
      const ps1Item = vm.items.find((x) => x.file === "dom_test.ps1");
      const pyItem = vm.items.find((x) => x.file === "dom_test.py");
      assert(ps1Item && ps1Item.state === "error", `p1-3a: failed dom_test.ps1 stays test-RED (got ${JSON.stringify(ps1Item)})`);
      assert(pyItem && pyItem.state === "done" && pyItem.key === "verified", `p1-3b: passing dom_test.py marked verified (got ${JSON.stringify(pyItem)})`);
      assert(!vm.isDone && vm.nextStep !== "All planned files verified", `p1-3c: Task Plan does NOT claim All planned files verified while dom_test.ps1 is red (${vm.nextStep})`);
    }

    // ── 4) Task Plan re-edit downgrade + UI written vs verified + follow-up sync + stopped teardown + Reviewer openIssue
    {
      const ui = mkUi();
      const g = new Agent({ ...baseCfg }, ui);
      g.setTaskState({
        objective: "Build QR Studio",
        files: "main.py: verified\ntest_qr.py: verified",
        nextStep: "All planned files verified",
        openIssue: "",
      });
      // Re-edit downgrades verified → edited (written, NOT done)
      g.updateTaskFileStatuses([path.join(ws, "main.py")], "edited");
      const vmAfterEdit = parseTaskPlan(g.getTaskState(), ws);
      const mainItem = vmAfterEdit.items.find((x) => x.file === "main.py");
      assert(
        mainItem && mainItem.state === "written" && mainItem.key === "edited" && vmAfterEdit.done === 1 && vmAfterEdit.written === 2 && !vmAfterEdit.isDone,
        `p1-4a: re-editing a verified file downgrades it to written/edited (${JSON.stringify(vmAfterEdit)})`,
      );

      // Follow-up turn clears stale "All planned files verified" banner; unverified turn never restores it
      g.setTaskState({
        objective: "Build QR Studio",
        files: "main.py: verified",
        nextStep: "All planned files verified",
        openIssue: "",
      });
      g.provider = { chatAuto: async (_m, onD) => { const t = "It works."; onD(t); return { content: t, finishReason: "stop" }; } };
      await g.run("run the app and test Scan tab");
      assert(
        g.getTaskState().nextStep !== "All planned files verified",
        `p1-4b: follow-up turn clears stale 'All planned files verified' (got: ${g.getTaskState().nextStep})`,
      );

      // Reviewer ISSUES FOUND records [Reviewer] openIssue and prevents false allVerified
      g.setTaskState({
        objective: "Build QR Studio",
        files: "main.py: verified\ntest_app.py: verified",
        nextStep: "All planned files verified",
        openIssue: "",
      });
      g.tools.set("review", {
        spec: { name: "review", description: "r", parameters: {} },
        run: async () => ({ output: "ISSUES FOUND: test_app.py only uses hasattr checks" }),
      });
      let k = 0;
      const revScript = ['<mtool>{"name":"review","args":{"focus":"test_app.py"}}</mtool>', "Noted."];
      g.provider = { chatAuto: async (_m, onD) => { const t = revScript[Math.min(k++, revScript.length - 1)]; onD(t); return { content: t, finishReason: "stop" }; } };
      await g.run("review the test suite");
      const stRev = g.getTaskState();
      assert(stRev.openIssue.includes("[Reviewer]") && stRev.nextStep !== "All planned files verified", `p1-4c: Reviewer ISSUES FOUND updates Task Plan openIssue & nextStep (${JSON.stringify(stRev)})`);
    }

    // ── 5) Prompt & Reviewer weak-assertion rules present
    {
      const subSrc = fs.readFileSync(path.join(__dirname, "..", "src", "agent", "subagent.ts"), "utf8");
      const prSrc = fs.readFileSync(path.join(__dirname, "..", "src", "agent", "prompt.ts"), "utf8");
      const natSrc = fs.readFileSync(path.join(__dirname, "..", "src", "agent", "native_prompt.ts"), "utf8");
      assert(subSrc.includes("hasattr/callable/assertIsNotNone"), "p1-5a: Reviewer prompt includes weak-assertion detector");
      assert(prSrc.includes("computer_window") && prSrc.includes("hasattr"), "p1-5b: prompt.ts documents computer_window E2E loop & rejects hasattr-only UI tests");
      assert(natSrc.includes("computer_window") && natSrc.includes("hasattr"), "p1-5c: native_prompt.ts documents computer_window E2E loop & rejects hasattr-only UI tests");
    }
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nP1 SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(1); });
