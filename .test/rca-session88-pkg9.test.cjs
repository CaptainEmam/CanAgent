#!/usr/bin/env node
"use strict";

/**
 * Package 9 — App-Scoped GUI Sandbox Approval Regression & Security Tests:
 *  1) `computer_window {action:"log"}` auto-approves under `ask` (read-only),
 *     but remains blocked under `permissions.computer = "deny"`.
 *  2) `computer_window {action:"launch"}` ALWAYS asks approval and shows a
 *     clear human-readable summary with the bounded scope notice.
 *  3) 5-layer runtime containment fences:
 *     - PID Fence (launched PIDs allowed; external PIDs / title-only ask)
 *     - Bounding-Box Fence (in-rect allowed; out-of-rect asks)
 *     - Shell-Focus Fence (cmd/powershell/wt/Run dialog ALWAYS ask)
 *     - System-Escape Hotkey Fence (alt+tab, alt+f4, ctrl+esc, ctrl+shift+esc,
 *       ctrl+alt+del, win+r, alt+space ALWAYS ask)
 *     - Immediate revocation when launched app exits
 *  4) Full Agent end-to-end test: `permissions.computer = "ask"` triggers
 *     exactly 1 approval for `launch`, 0 for `log`, and respects `deny`.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  isSystemEscapeChord,
  isPointInRect,
  canAutoApproveComputerAction,
} = require("../dist/plugins/desktop/tools.js");
const { ServerUi } = require("../dist/server/ui.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.error("FAIL  " + msg);
  }
}

async function main() {
  console.log("── Package 9 App-Scoped GUI Sandbox Tests ──");

  // ── 1) Pure helpers: system-escape chords & bounding-box containment
  for (const dangerous of ["win+r", "meta+d", "alt+tab", "alt+shift+tab", "alt+f4", "alt+esc", "alt+space", "ctrl+esc", "ctrl+shift+esc", "ctrl+alt+del", "ctrl+alt+delete"]) {
    assert(isSystemEscapeChord(dangerous) === true, `pkg9-chord: blocks system escape chord "${dangerous}"`);
  }
  for (const safe of ["Enter", "Tab", "Backspace", "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+s", "Down", "F5"]) {
    assert(isSystemEscapeChord(safe) === false, `pkg9-chord: permits normal in-app key "${safe}"`);
  }

  const rect = { x: 100, y: 100, w: 800, h: 600 };
  assert(isPointInRect(100, 100, rect) === true, "pkg9-rect: top-left edge inside");
  assert(isPointInRect(500, 400, rect) === true, "pkg9-rect: center inside");
  assert(isPointInRect(900, 700, rect) === true, "pkg9-rect: bottom-right edge inside");
  assert(isPointInRect(99, 400, rect) === false, "pkg9-rect: left of window outside");
  assert(isPointInRect(950, 400, rect) === false, "pkg9-rect: right of window outside");
  assert(isPointInRect(500, 750, rect) === false, "pkg9-rect: below window (taskbar) outside");

  // ── 2) Containment matrix with launched app fixture
  const app = {
    pid: 1000,
    guiPid: 2000,
    command: "python qr_studio.py",
    logPath: "gui.log",
    startedAt: Date.now(),
    rect,
    exited: false,
  };
  const launched = [app];
  const refs = new Map([
    [1, { ref: 1, name: "Generate QR", x: 300, y: 250, w: 120, h: 32, pid: 2000, source: "ocr" }],
    [2, { ref: 2, name: "Chrome Address Bar", x: 300, y: 250, w: 300, h: 28, pid: 9999, source: "uia" }],
    [3, { ref: 3, name: "Outside Button", x: 1200, y: 900, w: 80, h: 30, pid: 2000, source: "ocr" }],
  ]);
  const focusedApp = { pid: 2000, process: "python", title: "QR Code Studio" };
  const focusedChrome = { pid: 9999, process: "chrome", title: "Bank - Google Chrome" };
  const focusedShell = { pid: 2000, process: "powershell", title: "Windows PowerShell" };

  // 2a: log read-only allowed even with empty launched list
  assert(
    (await canAutoApproveComputerAction({ name: "computer_window", args: { action: "log", pid: 2000 } }, { launched: [] })).allowed === true,
    "pkg9-policy: computer_window log auto-approves (read-only)",
  );
  // 2b: launch ALWAYS requires explicit approval
  assert(
    (await canAutoApproveComputerAction({ name: "computer_window", args: { action: "launch", command: "python qr_studio.py" } }, { launched })).allowed === false,
    "pkg9-policy: computer_window launch ALWAYS asks approval",
  );
  // 2c: focus/close PID fence
  assert(
    (await canAutoApproveComputerAction({ name: "computer_window", args: { action: "focus", pid: 2000 } }, { launched })).allowed === true,
    "pkg9-pid: focus approved launched PID auto-approves",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_window", args: { action: "focus", pid: 9999 } }, { launched })).allowed === false,
    "pkg9-pid: focus external PID still asks approval",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_window", args: { action: "focus", title: "Chrome" } }, { launched })).allowed === false,
    "pkg9-pid: focus by title substring still asks approval",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_window", args: { action: "close", pid: 2000 } }, { launched })).allowed === true,
    "pkg9-pid: close approved launched PID auto-approves",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_window", args: { action: "close", pid: 9999 } }, { launched })).allowed === false,
    "pkg9-pid: close external PID still asks approval",
  );

  // 2d: click ref & raw coordinate fence
  assert(
    (await canAutoApproveComputerAction({ name: "computer_click", args: { ref: 1 } }, { launched, refs })).allowed === true,
    "pkg9-click: ref owned by approved PID inside rect auto-approves",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_click", args: { ref: 2 } }, { launched, refs })).allowed === false,
    "pkg9-click: ref owned by external PID (Chrome) asks approval",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_click", args: { ref: 3 } }, { launched, refs })).allowed === false,
    "pkg9-click: ref outside window bounding box asks approval",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_click", args: { x: 400, y: 300 } }, { launched, focused: focusedApp })).allowed === true,
    "pkg9-click: raw (x,y) inside focused approved app auto-approves",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_click", args: { x: 20, y: 20 } }, { launched, focused: focusedApp })).allowed === false,
    "pkg9-click: raw (x,y) outside bounding box asks approval",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_click", args: { x: 400, y: 300 } }, { launched, focused: focusedChrome })).allowed === false,
    "pkg9-click: raw (x,y) when external Chrome is focused asks approval",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_click", args: { x: 400, y: 300 } }, { launched, focused: focusedShell })).allowed === false,
    "pkg9-click: raw (x,y) when shell is focused asks approval",
  );

  // 2e: scroll fence
  assert(
    (await canAutoApproveComputerAction({ name: "computer_scroll", args: { x: 400, y: 300, direction: "down" } }, { launched, focused: focusedApp })).allowed === true,
    "pkg9-scroll: scroll inside focused approved app auto-approves",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_scroll", args: { x: 10, y: 10, direction: "down" } }, { launched, focused: focusedApp })).allowed === false,
    "pkg9-scroll: scroll outside bounding box asks approval",
  );

  // 2f: type & key fences (PID + Shell + System-Hotkey)
  assert(
    (await canAutoApproveComputerAction({ name: "computer_type", args: { text: "https://example.com" } }, { launched, focused: focusedApp })).allowed === true,
    "pkg9-type: typing into focused approved app auto-approves",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_type", args: { text: "secret" } }, { launched, focused: focusedChrome })).allowed === false,
    "pkg9-type: typing when external window focused asks approval",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_type", args: { text: "whoami" } }, { launched, focused: focusedShell })).allowed === false,
    "pkg9-type: typing when shell focused ALWAYS asks approval (F14)",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_key", args: { key: "Enter" } }, { launched, focused: focusedApp })).allowed === true,
    "pkg9-key: Enter inside focused approved app auto-approves",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_key", args: { key: "alt+tab" } }, { launched, focused: focusedApp })).allowed === false,
    "pkg9-key: alt+tab ALWAYS asks approval even inside approved app",
  );
  assert(
    (await canAutoApproveComputerAction({ name: "computer_key", args: { key: "alt+f4" } }, { launched, focused: focusedApp })).allowed === false,
    "pkg9-key: alt+f4 ALWAYS asks approval even inside approved app",
  );

  // 2g: immediate revocation on exit
  const exitedApp = { ...app, exited: true };
  assert(
    (await canAutoApproveComputerAction({ name: "computer_type", args: { text: "hi" } }, { launched: [exitedApp], focused: focusedApp })).allowed === false,
    "pkg9-revoke: exited app immediately revokes scoped auto-approval",
  );

  // ── 3) ServerUi.approvalSummary disclosure for computer_window launch
  const summary = ServerUi.approvalSummary({
    name: "computer_window",
    args: {
      action: "launch",
      command: "python qr_studio.py",
      _scope: "Grants bounded focus/click/type/key/scroll/close inside ONLY this launched window",
    },
  });
  assert(
    summary.includes("Launch GUI app: python qr_studio.py") && summary.includes("ONLY this launched window"),
    `pkg9-ui: approvalSummary clearly discloses command and bounded scope (got: ${summary})`,
  );

  // ── 4) Agent-level gate integration: `ask` vs `deny`
  const origCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg9-"));
  setWorkspace(ws);
  try {
    const approvalsAsked = [];
    const ui = {
      assistantStreamStart() { return { onDelta() {}, end() {} }; },
      toolStarted() {},
      toolStatus() {},
      toolDone() {},
      toolError() {},
      warn() {},
      approveTool: async (kind, call) => {
        approvalsAsked.push({ kind, name: call.name, action: call.args.action, scope: call.args._scope });
        return true;
      },
      renderMarkdown() {},
    };
    const agent = new Agent(
      {
        model: "Qwen3.6-35B-A3B",
        baseURL: "http://127.0.0.1:8080/v1",
        apiKey: "",
        maxIterations: 10,
        nativeTools: true,
        permissions: { bash: "allow", write: "allow", edit: "allow", computer: "ask" },
      },
      ui,
    );
    agent.tools.set("computer_window", {
      spec: { name: "computer_window", description: "stub", parameters: {}, needsPermission: "computer" },
      run: async (args) => ({ output: `ran ${args.action}` }),
    });

    // launch asks approval with _scope
    const s1 = [];
    await agent.execToolCall({ name: "computer_window", args: { action: "launch", command: "python qr_studio.py" } }, undefined, s1);
    // log auto-approves without asking!
    const s2 = [];
    await agent.execToolCall({ name: "computer_window", args: { action: "log", pid: 123 } }, undefined, s2);
    assert(approvalsAsked.length === 1, `pkg9-agent: asked approval ONLY once (for launch, NOT for log; got ${approvalsAsked.length})`);
    assert(Boolean(approvalsAsked[0]?.scope), "pkg9-agent: launch approval carries bounded _scope disclosure");
    assert((s2[0] || "").includes("ran log"), "pkg9-agent: read-only log executed cleanly under ask");

    // With permissions.computer = "deny", even log is strictly blocked!
    const agentDeny = new Agent(
      {
        model: "Qwen3.6-35B-A3B",
        baseURL: "http://127.0.0.1:8080/v1",
        apiKey: "",
        maxIterations: 10,
        nativeTools: true,
        permissions: { bash: "allow", write: "allow", edit: "allow", computer: "deny" },
      },
      ui,
    );
    agentDeny.tools.set("computer_window", {
      spec: { name: "computer_window", description: "stub", parameters: {}, needsPermission: "computer" },
      run: async (args) => ({ output: `ran ${args.action}` }),
    });
    const s3 = [];
    await agentDeny.execToolCall({ name: "computer_window", args: { action: "log", pid: 123 } }, undefined, s3);
    assert(
      (s3[0] || "").includes("permission denied"),
      `pkg9-agent: permissions.computer='deny' still blocks even log unconditionally (got: ${s3[0]})`,
    );
  } finally {
    setWorkspace(origCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ }
  }

  console.log(`\nPackage 9 tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
