/* Package 7 (Session 2 RCA 2026-11-30) — Two-Tier Automated UI / GUI / Web E2E
 * Verification Pipeline:
 * 1) Deterministic app-surface detection (desktop-gui / web-ui / none).
 * 2) Exact Session 2 reproduction: helper-only pytest passing NEVER locks
 *    qr_studio.py or allows premature completion; barrier enforces live
 *    computer_window launch → inspect → interact → clean log → close.
 * 3) Startup ValueError crash allows immediate edit (no FILE LOCKED) + re-run.
 * 4) Strict invalidation on post-verify app edit + honest `unverified` outcome
 *    if model refuses after 2 nudges.
 * 5) Web UI browser E2E gate (`browser_navigate` → `[DOM HEALTH] OK` → interact)
 *    + plugin-disabled fallback paths (zero deadlock).
 * 6) EvidenceTracker catches `ValueError` inside `computer_window` logs. */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const {
  detectAppSurfaceFromFile,
  detectAppSurface,
  UiVerificationGate,
} = require("../dist/agent/ui-verify-gate.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");
const { EvidenceTracker } = require("../ui/evidence-card.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

function mkUi() {
  return {
    warns: [],
    statuses: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus(m) { this.statuses.push(String(m)); },
    toolDone() {},
    toolError() {},
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 25,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", computer: "allow", browser: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg7-"));
  setWorkspace(ws);

  try {
    // 1) Pure surface classifier
    assert(
      detectAppSurfaceFromFile("qr_studio.py", "import customtkinter as ctk\nclass QRStudio(ctk.CTk): pass\n") === "desktop-gui",
      "pkg7: classifies CustomTkinter app as desktop-gui",
    );
    assert(
      detectAppSurfaceFromFile("tests/test_qr_studio.py", "import customtkinter\n") === "none",
      "pkg7: ignores test files when detecting app surface",
    );
    assert(
      detectAppSurfaceFromFile("index.html", "<!doctype html><html><body><div>Hi</div></body></html>") === "web-ui",
      "pkg7: classifies HTML app as web-ui",
    );
    assert(
      detectAppSurfaceFromFile("src/App.tsx", "export default function App() { return <div/>; }") === "web-ui",
      "pkg7: classifies React TSX app as web-ui",
    );
    assert(
      detectAppSurfaceFromFile("calc.py", "def add(a, b): return a + b\n") === "none",
      "pkg7: classifies pure logic Python script as none (zero overhead)",
    );

    // 2) Exact Session 2 Reproduction:
    //    Write qr_studio.py + unit tests → pytest 14 passed → tries to conclude →
    //    BLOCKED by Tier-2 GUI gate → launches GUI → hits ValueError → edits
    //    qr_studio.py (NOT FILE LOCKED!) → re-launches → tree → click → clean log →
    //    close → completes honestly with 100% verified Task Plan!
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      // Register mock computer_* tools to simulate enabled computer plugin
      let launchCount = 0;
      const stub = (name, fn) => agent.tools.set(name, { spec: { name, description: name, parameters: {} }, run: fn });
      stub("computer_window", async (args) => {
        if (args.action === "launch") {
          launchCount++;
          if (launchCount === 1) {
            return {
              output:
                "ERROR: launched process exited early (exit code: 1) — check startup log:\n" +
                "ValueError: ['segmented_button_selected_fg_color'] are not supported arguments.",
            };
          }
          return { output: "launched pid=4242 (QR Code Studio) · log=.canagent/gui-logs/app.log" };
        }
        if (args.action === "log") return { output: "log for pid=4242 (running): (empty — no errors)" };
        if (args.action === "close") return { output: "closed pid=4242" };
        return { output: "ok" };
      });
      stub("computer_tree", async () => ({ output: "[1] Tab 'Generate QR'\n[2] Tab 'Scan QR'\n[3] Button 'Save PNG'" }));
      stub("computer_click", async () => ({ output: "clicked [2] Tab 'Scan QR'" }));

      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({ output: "stdout:\n14 passed in 0.54s\nexit code: 0 (success)" }),
      });

      const appPath = path.join(ws, "qr_studio.py");
      const testPath = path.join(ws, "tests", "test_qr_studio.py");
      let round = 0;
      let sawLiveUiNudge = false;
      let editAfterCrashBlocked = false;

      agent.provider = {
        chatTools: async (msgs) => {
          round++;
          if (msgs.some((m) => m.content && m.content.includes("[live UI verification required]"))) {
            sawLiveUiNudge = true;
          }
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "p1", name: "plan", args: { objective: "Build QR Studio", files: "qr_studio.py: pending, tests/test_qr_studio.py: pending", next_step: "Create files" } },
                { id: "w1", name: "write", args: { path: appPath, content: "import customtkinter as ctk\nclass QRStudio(ctk.CTk):\n    pass\n# bad kwarg\n" } },
              ],
            };
          }
          if (round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "w2", name: "write", args: { path: testPath, content: "def test_helper(): assert 1 == 1\n" } },
                { id: "b1", name: "bash", args: { command: "python -m pytest tests/test_qr_studio.py -q" } },
              ],
            };
          }
          if (round === 3) {
            // Premature summary attempt right after helper-only pytest!
            return { content: "QR Studio is ready! 14 passed.", finishReason: "stop", toolCalls: [] };
          }
          if (round === 4) {
            // Launch crashes with ValueError!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "cw1", name: "computer_window", args: { action: "launch", command: "python qr_studio.py" } }],
            };
          }
          if (round === 5) {
            // Fix qr_studio.py (must NOT hit FILE LOCKED!)
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "e1", name: "edit", args: { path: appPath, oldString: "# bad kwarg", newString: "# fixed kwarg" } }],
            };
          }
          if (round === 6) {
            const lastTool = msgs[msgs.length - 1]?.content || "";
            if (lastTool.includes("FILE LOCKED")) editAfterCrashBlocked = true;
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "cw2", name: "computer_window", args: { action: "launch", command: "python qr_studio.py" } },
                { id: "ct1", name: "computer_tree", args: { pid: 4242 } },
                { id: "cc1", name: "computer_click", args: { ref: 2 } },
                { id: "cl1", name: "computer_window", args: { action: "log", pid: 4242 } },
                { id: "cx1", name: "computer_window", args: { action: "close", pid: 4242 } },
              ],
            };
          }
          return { content: "QR Studio launched, tested interactively, log clean, and closed.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Build a QR Code Studio desktop app using CustomTkinter");
      assert(sawLiveUiNudge === true, "pkg7: premature summary after unit-only pytest intercepted by [live UI verification required]");
      assert(editAfterCrashBlocked === false, "pkg7: qr_studio.py was NOT prematurely FILE LOCKED before live GUI E2E");
      assert(launchCount === 2, `pkg7: launched GUI twice (1 crash + 1 clean after fix, got ${launchCount})`);
      assert(agent.turnOutcome === "completed", `pkg7: completed cleanly only after live GUI E2E passed (got ${agent.turnOutcome})`);
      assert(
        agent.getTaskState().nextStep === "All planned files verified",
        `pkg7: Task Plan reached All planned files verified after Tier-2 E2E (got ${agent.getTaskState().nextStep})`,
      );
    }

    // 3) Stubborn model ignores 2 live UI nudges → honest `unverified` (NEVER `completed`!)
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);
      agent.tools.set("computer_window", { spec: { name: "computer_window", description: "cw", parameters: {} }, run: async () => ({ output: "ok" }) });
      const appPath2 = path.join(ws, "stubborn_gui.py");
      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "w1", name: "write", args: { path: appPath2, content: "import tkinter as tk\nroot = tk.Tk()\n" } }],
            };
          }
          return { content: "Done, please test it manually.", finishReason: "stop", toolCalls: [] };
        },
      };
      await agent.run("Build a tiny tkinter app");
      assert(
        agent.turnOutcome === "unverified",
        `pkg7: refusing live GUI E2E after 2 nudges ends honestly as unverified (got ${agent.turnOutcome})`,
      );
      assert(
        ui.warns.filter((w) => w.includes("live desktop-gui E2E verification incomplete")).length === 2,
        "pkg7: bounded to exactly 2 live UI verification nudges (zero infinite loop)",
      );
    }

    // 4) Web UI gate: [DOM HEALTH] ISSUES DETECTED blocks; clean navigate→snapshot→click passes; edit invalidates!
    {
      const gate = new UiVerificationGate();
      const opts = { surface: "web-ui", entryFile: "index.html", hasComputerPlugin: false, hasBrowserPlugin: true };
      gate.observeRound(
        [{ name: "browser_navigate", args: { url: "http://127.0.0.1:8123/" } }, { name: "browser_snapshot", args: {} }],
        ["navigated ok", "[DOM HEALTH] ISSUES DETECTED: TypeError: null"],
        opts,
      );
      assert(gate.isSatisfied("web-ui", false, true) === false, "pkg7: [DOM HEALTH] ISSUES DETECTED keeps Web UI gate closed");

      gate.observeRound(
        [
          { name: "browser_snapshot", args: {} },
          { name: "browser_click", args: { ref: 1 } },
        ],
        ["[DOM HEALTH] OK — 0 errors", "clicked [1]"],
        opts,
      );
      assert(gate.isSatisfied("web-ui", false, true) === true, "pkg7: clean navigate + [DOM HEALTH] OK + click satisfies Web UI gate");

      // Strict invalidation on subsequent edit
      gate.noteCodeMutation();
      assert(gate.isSatisfied("web-ui", false, true) === false, "pkg7: code edit invalidates prior live UI verification");
    }

    // 5) Plugin-disabled fallbacks (zero deadlock!)
    {
      // Desktop fallback: helper-only test does NOT satisfy; real instantiation test DOES
      const gate = new UiVerificationGate();
      const helperTestPath = path.join(ws, "test_helper_only.py");
      fs.writeFileSync(helperTestPath, "def test_math(): assert 1 + 1 == 2\n", "utf8");
      const realUiTestPath = path.join(ws, "test_real_ui.py");
      fs.writeFileSync(realUiTestPath, "def test_win(): app = App(); app.update(); app.destroy()\n", "utf8");

      const optsDeskOff = { surface: "desktop-gui", entryFile: "qr_studio.py", hasComputerPlugin: false, hasBrowserPlugin: false, cwd: ws };
      gate.observeRound([{ name: "run_tests", args: { path: helperTestPath } }], ["1 passed\nexit code: 0 (success)"], optsDeskOff);
      assert(gate.isSatisfied("desktop-gui", false, false) === false, "pkg7: helper-only test does NOT satisfy desktop fallback");

      gate.observeRound([{ name: "run_tests", args: { path: realUiTestPath } }], ["1 passed\nexit code: 0 (success)"], optsDeskOff);
      assert(gate.isSatisfied("desktop-gui", false, false) === true, "pkg7: real window update()+destroy() test satisfies desktop fallback");

      // Web fallback: HTTP 200 satisfies
      const gateWeb = new UiVerificationGate();
      const optsWebOff = { surface: "web-ui", entryFile: "index.html", hasComputerPlugin: false, hasBrowserPlugin: false, cwd: ws };
      gateWeb.observeRound(
        [{ name: "bash", args: { command: 'curl -s -o NUL -w "%{http_code}" http://127.0.0.1:8123/' } }],
        ["stdout:\n200\nexit code: 0 (success)"],
        optsWebOff,
      );
      assert(gateWeb.isSatisfied("web-ui", false, false) === true, "pkg7: local HTTP 200 satisfies web fallback when browser plugin disabled");
    }

    // 6) EvidenceTracker catches ValueError in computer_window log
    {
      const t = new EvidenceTracker();
      t.feed({ type: "tool-start", id: "cw1", name: "computer_window", args: { action: "launch", command: "python qr_studio.py" } });
      t.feed({ type: "tool-done", id: "cw1", seq: 2, meta: { outputPreview: "launched pid=99" } });
      t.feed({ type: "tool-start", id: "cw2", name: "computer_window", args: { action: "log", pid: 99 } });
      t.feed({ type: "tool-done", id: "cw2", seq: 4, meta: { outputPreview: "ValueError: ['segmented_button_selected_fg_color'] are not supported arguments." } });
      t.feed({ type: "done", outcome: "completed", mode: "build" });
      const snap = t.snapshot();
      assert(
        snap.kind === "failed" && snap.status.includes("GUI runtime error in log"),
        `pkg7: EvidenceTracker flags ValueError inside computer_window log (${snap.status})`,
      );
    }
  } finally {
    setWorkspace(prev);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nrca-session88-pkg7.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
