/* Deep RCA Phase 2 — Verification & Live Contract Map Regression Suite
 * Verifies:
 *   1) Python AST + stdlib submodule + local workspace symbol/import checker (`diagnostics.ts`)
 *   2) Zero false positives on try/except optional imports, TYPE_CHECKING, and 3rd-party packages
 *   3) Same-round `write` tool feedback catches broken stdlib/local imports immediately
 *   4) KV-cache-safe `buildSessionContractMap` renders live disk APIs & skips test files
 *   5) Pre-Delivery Static & Import Health Gate blocks broken multi-file delivery & passes cleanly when fixed
 * Author: CanAgent */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");
const { detectPython } = require("../dist/pythonenv.js");
const { runPythonStaticCheck, runFileDiagnostics, checkMutatedFilesStaticHealth } = require("../dist/tools/diagnostics.js");
const { buildSessionContractMap } = require("../dist/agent/round-context.js");
const { nativeSystemPrompt } = require("../dist/agent/native_prompt.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS ", msg);
  } else {
    fail++;
    console.error("FAIL ", msg);
  }
}

function mkUi() {
  const warns = [];
  return {
    warns,
    info() {},
    warn(m) { warns.push(String(m)); },
    error(m) { warns.push("ERR:" + m); },
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    roundStart() {},
    assistantText() {},
    assistantThinking() {},
    toolStart() {},
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    askPermission: async () => "allow",
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated() {},
  };
}

const baseCfg = {
  model: "generic-model",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 15,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  adaptiveThinking: false,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-p2-"));
  setWorkspace(ws);

  try {
    const py = await detectPython(ws);
    assert(Boolean(py), "p2-env: Python detected for static AST/import verification");

    if (py) {
      /* ── 1) Stdlib submodule typos vs valid stdlib + optional imports ── */
      {
        const dir = path.join(ws, "stdlib-check");
        fs.mkdirSync(dir, { recursive: true });
        const badGui = path.join(dir, "train_panel.py");
        fs.writeFileSync(badGui, "import tkinter.filedield as filedialog\n\ndef open_it():\n    return filedialog\n", "utf8");
        const issues = await runPythonStaticCheck([badGui], dir, py);
        assert(
          issues.some((l) => l.includes("tkinter.filedield") && /ModuleNotFoundError/i.test(l)),
          `p2-1a [stdlib-typo]: catches tkinter.filedield typo (got: ${JSON.stringify(issues)})`,
        );

        const goodFile = path.join(dir, "clean_imports.py");
        fs.writeFileSync(
          goodFile,
          [
            "from typing import TYPE_CHECKING",
            "import os.path",
            "import tkinter.filedialog as filedialog",
            "from collections.abc import Mapping",
            "import totally_uninstalled_third_party_pkg",
            "try:",
            "    import tkinter.optional_nonexistent_fallback",
            "except ImportError:",
            "    pass",
            "if TYPE_CHECKING:",
            "    import tkinter.typing_only_fake",
          ].join("\n") + "\n",
          "utf8",
        );
        const goodIssues = await runPythonStaticCheck([goodFile], dir, py);
        assert(
          goodIssues.length === 0,
          `p2-1b [zero-fp]: valid stdlib, try/except, TYPE_CHECKING, and 3rd-party imports produce 0 issues (got: ${JSON.stringify(goodIssues)})`,
        );
      }

      /* ── 2) Local workspace module & imported symbol verification ── */
      {
        const dir = path.join(ws, "local-imports");
        fs.mkdirSync(path.join(dir, "neural_network"), { recursive: true });
        fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
        fs.writeFileSync(path.join(dir, "neural_network", "__init__.py"), "", "utf8");
        fs.writeFileSync(
          path.join(dir, "neural_network", "datasets.py"),
          "def get_xor_dataset():\n    return [], []\n\ndef get_iris_dataset():\n    return [], []\n",
          "utf8",
        );
        const badTest = path.join(dir, "tests", "test_nn.py");
        fs.writeFileSync(
          badTest,
          "from neural_network.datasets import generate_xor_data\nfrom neural_network.ghost_mod import Foo\n",
          "utf8",
        );
        const issues = await runPythonStaticCheck([badTest], dir, py);
        assert(
          issues.some((l) => l.includes("generate_xor_data") && l.includes("get_xor_dataset")),
          `p2-2a [local-sym]: catches missing imported symbol and hints available symbols (got: ${JSON.stringify(issues)})`,
        );
        assert(
          issues.some((l) => l.includes("neural_network.ghost_mod") && /ModuleNotFoundError/i.test(l)),
          `p2-2b [local-mod]: catches missing local submodule (got: ${JSON.stringify(issues)})`,
        );

        fs.writeFileSync(badTest, "from neural_network.datasets import get_xor_dataset, get_iris_dataset\n", "utf8");
        const fixedIssues = await runPythonStaticCheck([badTest], dir, py);
        assert(fixedIssues.length === 0, `p2-2c [local-clean]: fixed local imports pass cleanly (got: ${JSON.stringify(fixedIssues)})`);

        const diagRes = await runFileDiagnostics(badTest, dir, {
          detectPython: async () => py,
          hasRuff: async () => false,
        });
        assert(diagRes && diagRes.ok === true, "p2-2d [file-diag]: runFileDiagnostics reports clean on valid file");
      }

      /* ── 3) Same-round write tool flags broken stdlib import immediately ── */
      {
        const dir = path.join(ws, "post-write");
        fs.mkdirSync(dir, { recursive: true });
        setWorkspace(dir);
        const ui = mkUi();
        const agent = new Agent(baseCfg, ui);
        const res = await agent.tools.get("write").run(
          {
            path: path.join(dir, "bad_panel.py"),
            content: "import tkinter.filedield as filedialog\n\ndef run():\n    return filedialog\n",
          },
          { cwd: dir, askPermission: async () => "allow", ui },
        );
        assert(
          res.output.includes("tkinter.filedield") && /static\/import check FAILED/i.test(res.output),
          `p2-3 [post-write]: write tool flags tkinter.filedield immediately in same round (out=${res.output.slice(0, 220)})`,
        );
      }
    }

    /* ── 4) Live Session Contract Map renders source APIs & excludes test files ── */
    {
      const dir = path.join(ws, "contract-map");
      fs.mkdirSync(path.join(dir, "engine"), { recursive: true });
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
      const engPath = path.join(dir, "engine", "net.py");
      const testPath = path.join(dir, "tests", "test_net.py");
      fs.writeFileSync(
        engPath,
        "class NeuralNetwork:\n    def __init__(self, lr=0.01):\n        pass\n    def train(self, X, y):\n        pass\n",
        "utf8",
      );
      fs.writeFileSync(testPath, "def test_dummy():\n    assert True\n", "utf8");

      const sf = new Map([
        ["engine/net.py", "created"],
        ["tests/test_net.py", "created"],
      ]);
      const mapText = buildSessionContractMap(sf, dir);
      assert(
        mapText.includes("WORKSPACE API CONTRACTS") &&
          mapText.includes("engine/net.py") &&
          mapText.includes("class NeuralNetwork(") &&
          mapText.includes("train(X,y)") &&
          !mapText.includes("test_net.py"),
        `p2-4a [contract-map]: renders live source APIs and omits test files (got:\n${mapText})`,
      );
      const np = nativeSystemPrompt(dir, "2026-12-06");
      assert(
        np.includes("WORKSPACE API CONTRACTS") && np.includes("WITHOUT `-x`"),
        "p2-4b [prompt]: native prompt includes contract-alignment and full-suite-first guidance",
      );
    }

    /* ── 5) Pre-Delivery Cross-File Static & Import Health Gate catches silent refactor breakage ── */
    if (py) {
      const dir = path.join(ws, "predelivery-gate");
      fs.mkdirSync(dir, { recursive: true });
      setWorkspace(dir);
      const ui = mkUi();
      const agent = new Agent(baseCfg, ui);
      const engFile = path.join(dir, "engine.py");
      const helperFile = path.join(dir, "helper.py");
      let round = 0;
      let sawGateNotice = false;

      agent.provider = {
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest() {},
        resetOneShots() {},
        chatTools: async (msgs) => {
          round++;
          if (msgs.some((m) => String(m.content || "").includes("[pre-delivery static check failed]"))) {
            sawGateNotice = true;
          }
          if (round === 1) {
            // Both files are initially 100% clean
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "w1", name: "write", args: { path: engFile, content: "def compute(x):\n    return x + 1\n" } },
                { id: "w2", name: "write", args: { path: helperFile, content: "from engine import compute\n\ndef run():\n    return compute(1)\n" } },
              ],
            };
          }
          if (round === 2) {
            // Refactor engine.py (clean in isolation!) -> silently breaks helper.py's import
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "e1", name: "edit", args: { path: engFile, oldString: "def compute(x):", newString: "def compute_v2(x):" } },
              ],
            };
          }
          if (round === 3) {
            // Agent tries to conclude without noticing helper.py is now broken
            return { content: "Renamed compute to compute_v2 cleanly.", finishReason: "stop", toolCalls: [] };
          }
          if (round === 4) {
            // After Pre-Delivery Gate catches helper.py's broken import, agent fixes helper.py
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                { id: "e2", name: "edit", args: { path: helperFile, oldString: "compute", newString: "compute_v2", replaceAll: true } },
              ],
            };
          }
          return { content: "Updated helper.py to compute_v2; all files verified.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Create engine.py and helper.py, then rename compute to compute_v2");
      assert(
        sawGateNotice && ui.warns.some((w) => /pre-delivery static\/import check/i.test(w)),
        `p2-5a [gate-blocks]: Pre-Delivery Gate catches silently broken cross-file import after refactor (sawGate=${sawGateNotice}, warns=${JSON.stringify(ui.warns)})`,
      );
      const remaining = await checkMutatedFilesStaticHealth([engFile, helperFile], dir, {
        detectPython: async () => py,
        hasRuff: async () => false,
      });
      assert(
        remaining.length === 0 && agent.turnOutcome === "completed",
        `p2-5b [gate-passes-after-fix]: after fixing helper.py, turn completes cleanly (remaining=${remaining.length}, outcome=${agent.turnOutcome})`,
      );
    }
  } finally {
    setWorkspace(prevCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nDeep RCA Phase 2 tests: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
