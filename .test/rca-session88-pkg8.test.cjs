#!/usr/bin/env node
"use strict";

/**
 * Session 3 RCA — Package 8 Regression Tests:
 *  1) Stale `openIssue: "Tests failed: ..."` clears immediately when unit tests
 *     turn green, even while Tier-2 Live GUI E2E is still pending.
 *  2) CJK foreign-glyph guard allows short quoted Unicode test literals (e.g.
 *     "日本語") inside explicit test files while still blocking CJK leakage in
 *     production/UI files, comments, identifiers, or mixed-script corruption.
 *  3) Desktop plugin (`computer_tree` / `computer_click`) auto-focuses the
 *     target PID before OCR capture and ref click, and hints on `:` OCR labels.
 *  4) Timeline cards classify `computer_*` as Desktop GUI and `review` as
 *     Code Review instead of generic "Tool".
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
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

function mkUi(events = []) {
  return {
    warns: [],
    statuses: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted(n, a) { events.push({ t: "start", n, a }); },
    toolStatus(m) { this.statuses.push(String(m)); events.push({ t: "status", m }); },
    toolDone(n, m) { events.push({ t: "done", n, m }); },
    toolError(n, e) { events.push({ t: "err", n, e }); },
    warn(m) { this.warns.push(String(m)); events.push({ t: "warn", m }); },
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated(s) { events.push({ t: "plan", s: s ? { ...s } : null }); },
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 15,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", computer: "allow", browser: "allow" },
};

async function main() {
  console.log("── Package 8 Regression Tests ──");

  const origCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg8-"));
  setWorkspace(ws);

  try {
    // ── 1) Stale `Tests failed:` openIssue clears when pytest turns green even with Tier-2 GUI pending
    {
      const events = [];
      const ui = mkUi(events);
      const agent = new Agent({ ...baseCfg }, ui);

      const stub = (name, run) => agent.tools.set(name, { spec: { name, description: name, parameters: {} }, run });
      let pytestRun = 0;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async (args) => {
          const cmd = String(args.command || "");
          if (cmd.includes("pytest")) {
            pytestRun++;
            if (pytestRun === 1) {
              return { output: "stdout:\nFAILED tests/test_qr_studio.py::test_a\n1 failed, 2 passed in 0.2s\nexit code: 1" };
            }
            return { output: "stdout:\n3 passed in 0.2s\nexit code: 0 (success)" };
          }
          return { output: "exit code: 0" };
        },
      });
      stub("computer_window", async (args) => {
        if (args.action === "launch") return { output: 'launched pid=4242 (window="QR Code Studio", rect=10,10 800x600)' };
        if (args.action === "log") return { output: "log for pid=4242 (running):\n(log empty — 0 errors/output so far)" };
        if (args.action === "close") return { output: "closed launched GUI app pid=4242." };
        return { output: "focused pid=4242" };
      });
      stub("computer_tree", async () => ({ output: 'Window "QR Code Studio"\n[OCR TEXT]\n  [ref=1] "Generate QR" center=(100,100) (80x24)' }));
      stub("computer_click", async () => ({ output: 'clicked left [ref=1] "Generate QR" (ocr) at (100,100) — computer_tree to observe.' }));

      const guiPy = "import customtkinter as ctk\nclass App(ctk.CTk):\n    pass\nif __name__ == '__main__':\n    App().mainloop()\n";
      const testPy = "def test_ok():\n    assert True\n";

      let round = 0;
      let sawOpenIssueAfterGreen = false;
      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (round === 1) {
            return {
              content: "",
              toolCalls: [
                { id: "c1", name: "plan", args: { objective: "Build QR app", files: "qr_studio.py: pending | tests/test_qr_studio.py: pending", next_step: "Create files" } },
                { id: "c2", name: "write", args: { path: "qr_studio.py", content: guiPy } },
                { id: "c3", name: "write", args: { path: "tests/test_qr_studio.py", content: testPy } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              toolCalls: [{ id: "c4", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          if (round === 3) {
            return {
              content: "",
              toolCalls: [{ id: "c5", name: "bash", args: { command: "python -m pytest -q" } }],
            };
          }
          if (round === 4) {
            // Inspect injected [TASK STATE] right after Round 3 green pytest!
            const joined = msgs.map((m) => String(m.content || "")).join("\n");
            if (/OPEN ISSUE:\s*Tests failed:/i.test(joined)) sawOpenIssueAfterGreen = true;
            return {
              content: "",
              toolCalls: [
                { id: "c6", name: "computer_window", args: { action: "launch", command: "python qr_studio.py" } },
                { id: "c7", name: "computer_tree", args: { pid: 4242 } },
                { id: "c8", name: "computer_click", args: { ref: 1 } },
                { id: "c9", name: "computer_window", args: { action: "log", pid: 4242 } },
                { id: "c10", name: "computer_window", args: { action: "close", pid: 4242 } },
              ],
            };
          }
          return { content: "All done and verified.", toolCalls: [] };
        },
      };

      await agent.run("Build QR desktop app");

      const planSnapshots = events.filter((e) => e.t === "plan" && e.s).map((e) => e.s);
      const guiStepSnapshot = planSnapshots.find((s) => /Run live GUI automation test on qr_studio\.py/i.test(s.nextStep || ""));
      assert(Boolean(guiStepSnapshot), "pkg8-1a: Tier-2 GUI pending step was emitted after green pytest");
      assert(
        guiStepSnapshot && guiStepSnapshot.openIssue === "",
        `pkg8-1b: stale 'Tests failed:' openIssue cleared immediately when pytest passed (got: ${JSON.stringify(guiStepSnapshot?.openIssue)})`,
      );
      assert(
        !sawOpenIssueAfterGreen,
        "pkg8-1c: Round 4 prompt [TASK STATE] no longer injects stale 'OPEN ISSUE: Tests failed:'",
      );
    }

    // ── 2) CJK foreign-glyph guard: test string exemption vs strict production/mixed-script block
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      agent.turnUserText = "Build a QR Code Studio with unit tests";

      // 2a: quoted short Unicode test literal in tests/test_qr_studio.py -> ALLOWED
      const sinkAllow = [];
      await agent.execToolCall(
        {
          name: "write",
          args: {
            path: "tests/test_qr_studio.py",
            content: 'def test_unicode():\n    data = "日本語"\n    assert len(data) == 3\n',
          },
        },
        undefined,
        sinkAllow,
      );
      assert(
        !(sinkAllow[0] || "").includes("corrupted token detected"),
        `pkg8-2a: short quoted CJK Unicode test literal allowed in test file (got: ${(sinkAllow[0] || "").slice(0, 80)})`,
      );

      // 2b: same CJK literal in production file qr_studio.py -> STILL BLOCKED
      const sinkProd = [];
      await agent.execToolCall(
        {
          name: "write",
          args: {
            path: "qr_studio.py",
            content: 'LABEL = "日本語"\n',
          },
        },
        undefined,
        sinkProd,
      );
      assert(
        (sinkProd[0] || "").includes("corrupted token detected"),
        "pkg8-2b: CJK literal in production source file is still strictly blocked",
      );

      // 2c: mixed Arabic+CJK corruption even in test file -> STILL BLOCKED
      const sinkMixed = [];
      await agent.execToolCall(
        {
          name: "write",
          args: {
            path: "tests/test_qr_studio.py",
            content: 'def test_bad():\n    s = "الجا登力"\n',
          },
        },
        undefined,
        sinkMixed,
      );
      assert(
        (sinkMixed[0] || "").includes("corrupted token detected"),
        "pkg8-2c: mixed Arabic+CJK corruption inside test file is still strictly blocked",
      );

      // 2d: unquoted CJK (comment/identifier) inside test file -> STILL BLOCKED
      const sinkComment = [];
      await agent.execToolCall(
        {
          name: "write",
          args: {
            path: "tests/test_qr_studio.py",
            content: "# 日本語 comment leak\ndef test_x():\n    pass\n",
          },
        },
        undefined,
        sinkComment,
      );
      assert(
        (sinkComment[0] || "").includes("corrupted token detected"),
        "pkg8-2d: unquoted CJK comment leak inside test file is still strictly blocked",
      );
    }

    // ── 3) Desktop tools auto-focus & static OCR label hint contracts
    {
      const repoRoot = path.resolve(__dirname, "..");
      const desktopSrc = fs.readFileSync(path.join(repoRoot, "src", "plugins", "desktop", "tools.ts"), "utf8");
      const ocrBlockIdx = desktopSrc.indexOf("await psOcrRegion(");
      const focusBeforeOcr = desktopSrc.lastIndexOf("await psFocusWindow({ pid: res.matchedWindow.pid })", ocrBlockIdx);
      assert(
        focusBeforeOcr > 0 && ocrBlockIdx > focusBeforeOcr,
        "pkg8-3a: computer_tree focuses targeted window PID before psOcrRegion OCR capture",
      );

      const clickIdx = desktopSrc.indexOf("await psClick(hit.x, hit.y");
      const focusBeforeClick = desktopSrc.lastIndexOf("await psFocusWindow({ pid: hit.pid })", clickIdx);
      assert(
        focusBeforeClick > 0 && clickIdx > focusBeforeClick,
        "pkg8-3b: computer_click focuses owning window PID before physical ref click",
      );

      assert(
        desktopSrc.includes('hit.source === "ocr"') && desktopSrc.includes("static label rather than an input box"),
        "pkg8-3c: computer_click emits guidance hint when clicking an OCR static label ending in ':'",
      );
    }

    // ── 4) Timeline cards classify desktop GUI and code review cleanly
    {
      const repoRoot = path.resolve(__dirname, "..");
      const tlSrc = fs.readFileSync(path.join(repoRoot, "ui", "timeline-cards.js"), "utf8");
      assert(
        tlSrc.includes('if (n.startsWith("computer_")) return "desktop";') &&
          tlSrc.includes('case "desktop": return t("واجهة سطح المكتب", "Desktop GUI");'),
        "pkg8-4a: timeline-cards classifies computer_* tools as Desktop GUI",
      );
      assert(
        tlSrc.includes('if (n === "review") return "review";') &&
          tlSrc.includes('case "review": return t("مراجعة الكود", "Code Review");'),
        "pkg8-4b: timeline-cards classifies review tool as Code Review",
      );
    }
  } finally {
    setWorkspace(origCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ }
  }

  console.log(`\nPackage 8 tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
