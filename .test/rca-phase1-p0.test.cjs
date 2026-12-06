/* Deep RCA Phase 1 (P0) — Comprehensive Regression Suite
 * Verifies all 6 model-agnostic P0 fixes from the Session 88 Deep RCA:
 *   1) Write-compression API outline preservation + Placeholder Write Shield
 *   2) RedPhaseThinkingController periodic refresh + diagnostic rethink triggers
 *   3) Reflection Gate × Advisory Mode anti-Catch-22 + non-silent arming + passive-read non-reset
 *   4) Progress-aware RoundFailureGuard (`extractPassedCount` monotonic progress credit)
 *   5) Dup-skip / verbatim-prose loop breaker + model-agnostic anti-loop perturbation
 *   6) GoalAnchor auto-resume preservation ("Continue from where you stopped...")
 * Author: CanAgent */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");
const { compressOldWriteCalls, extractCompactOutline } = require("../dist/agent/round-context.js");
const { RedPhaseThinkingController, RED_THINKING_REFRESH_INTERVAL } = require("../dist/agent/adaptive-thinking.js");
const { RoundFailureGuard, extractPassedCount } = require("../dist/agent/guards.js");
const { rotateGoalAnchor, isResumePrompt, INITIAL_GOAL_STATE } = require("../dist/agent/goal-anchor.js");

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
  const toolErrors = [];
  const toolDone = [];
  return {
    warns,
    toolErrors,
    toolDone,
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
    toolDone(name, out) { toolDone.push({ name, out: String(out || "") }); },
    toolError(name, err) { toolErrors.push(`${name}:${err}`); },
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
  maxIterations: 25,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  adaptiveThinking: false,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-p0-"));
  setWorkspace(ws);

  try {
    /* ── 1a) compressOldWriteCalls preserves compact API outline without bloating flat files ── */
    {
      const pySrc = [
        '"""Neural network engine."""',
        "import numpy as np",
        "",
        "class Layer:",
        "    def __init__(self, units, activation='relu'):",
        "        self.units = units",
        "    def forward(self, X):",
        "        return X",
        "    def backward(self, d_output, learning_rate=0.01):",
        "        return d_output",
        "",
        "def get_xor_dataset():",
        "    return [[0, 0]], [[0]]",
        "# padding\n".repeat(250),
      ].join("\n");
      const outline = extractCompactOutline(pySrc);
      assert(
        outline.includes("class Layer(") && outline.includes("forward(X)") && outline.includes("def get_xor_dataset()"),
        `p0-1a [outline]: Python API outline preserves classes, methods, and functions (got: ${outline})`,
      );

      const hist = [
        { role: "system", content: "SYS" },
        { role: "user", content: "Build engine" },
        { role: "assistant", content: "", toolCalls: [{ id: "w1", name: "write", args: { path: "nn.py", content: pySrc } }] },
        { role: "tool", tool_call_id: "w1", content: '<mresult tool="write">\nCreated nn.py (265 lines)\n</mresult>' },
        { role: "assistant", content: "", toolCalls: [{ id: "w2", name: "write", args: { path: "main.py", content: "print(1)\n" } }] },
        { role: "tool", tool_call_id: "w2", content: '<mresult tool="write">\nCreated main.py (1 lines)\n</mresult>' },
      ];
      const projected = compressOldWriteCalls(hist);
      const stub = projected[2].toolCalls[0].args.content;
      assert(
        stub.includes("omitted from older turn") && stub.includes("[API outline:") && stub.includes("class Layer("),
        `p0-1a [compress]: compressed write keeps omission marker AND compact API outline`,
      );
      assert(
        extractCompactOutline("x = 1\n".repeat(600)) === "",
        "p0-1a [flat]: flat files with no declarations produce empty outline",
      );
    }

    /* ── 1b) write tool rejects context-compression placeholder mimicry before touching disk ── */
    {
      const caseDir = path.join(ws, "placeholder-guard");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent(baseCfg, ui);
      const target = path.join(caseDir, "results_panel.py");
      const writeTool = agent.tools.get("write");
      let rejected = false;
      try {
        await writeTool.run(
          {
            path: target,
            content:
              "[saved 210 lines (7.4 KB) to C:\\ws\\gui\\results_panel.py on disk — omitted from older turn to save context; use read to inspect]",
          },
          { cwd: caseDir, askPermission: async () => "allow", ui },
        );
      } catch (e) {
        rejected = /WRITE REJECTED/i.test(String(e.message || e)) && /placeholder/i.test(String(e.message || e));
      }
      assert(
        rejected && !fs.existsSync(target),
        `p0-1b [shield]: write refuses context-compression placeholder and leaves disk untouched (rejected=${rejected}, exists=${fs.existsSync(target)})`,
      );
    }

    /* ── 2) RedPhaseThinkingController prevents prolonged thinking starvation ── */
    {
      const ctrl = new RedPhaseThinkingController();
      // First red error -> thinking enabled
      assert(
        ctrl.observeRound({ redVerify: true, verifiedGreen: false, errorFingerprint: "t.py::test_xor|AssertionError" }) === false,
        "p0-2a [red-init]: initial error keeps thinking enabled",
      );
      // Consecutive suppressed rounds: 1..(N-1) suppressed, then Nth refreshes thinking!
      const seq = [];
      for (let i = 1; i <= RED_THINKING_REFRESH_INTERVAL; i++) {
        seq.push(ctrl.observeRound({ redVerify: false, verifiedGreen: false }));
      }
      assert(
        seq.slice(0, RED_THINKING_REFRESH_INTERVAL - 1).every((s) => s === true) &&
          seq[RED_THINKING_REFRESH_INTERVAL - 1] === false,
        `p0-2b [refresh]: thinking refreshes automatically on suppressed round #${RED_THINKING_REFRESH_INTERVAL} (seq=${JSON.stringify(seq)})`,
      );
      // Explicit rethinkRequested (e.g. pyrun probe or persistent-failure feedback) immediately re-enables
      assert(
        ctrl.observeRound({ redVerify: false, verifiedGreen: false }) === true,
        "p0-2c [re-suppress]: returns to suppressed after refresh round",
      );
      assert(
        ctrl.observeRound({ redVerify: false, verifiedGreen: false, rethinkRequested: true }) === false,
        "p0-2d [rethink]: rethinkRequested immediately re-enables thinking",
      );
    }

    /* ── 3) Reflection Gate × Advisory Mode: never silent, never Catch-22, passive read doesn't reset ── */
    {
      const caseDir = path.join(ws, "refl-advisory");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);
      const fPath = path.join(caseDir, "app.py");
      fs.writeFileSync(fPath, "def f():\n    return 1\n", "utf8");

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 15 }, ui);
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => ({
          output: "stdout:\nFAILED tests/test_a.py::test_x - AssertionError: bad\n1 failed in 0.1s\nexit code: 1 (FAILED)",
        }),
      });

      let round = 0;
      const seenUserMsgs = [];
      agent.provider = {
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest() {},
        resetOneShots() {},
        chatTools: async (msgs) => {
          round++;
          const lastMsg = msgs[msgs.length - 1];
          if (lastMsg) seenUserMsgs.push(String(lastMsg.content || ""));
          // Rounds 1-4: 4 distinct bash test failures -> triggers PERSISTENT_FAILURE_FEEDBACK + arms Reflection Gate
          if (round <= 4) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `b${round}`, name: "bash", args: { command: `python -m pytest tests/test_a.py -k c${round}` } }],
            };
          }
          // Round 5: non-compliant plain-text explanation while Reflection Gate is armed
          if (round === 5) {
            return { content: "The issue is in app.py because f returns 1 instead of 2.", finishReason: "stop", toolCalls: [] };
          }
          // Round 6: passive read (MUST NOT reset advisoryGuard!)
          if (round === 6) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: "rd1", name: "read", args: { path: fPath } }],
            };
          }
          // Round 7 & 8: two more plain-text non-compliant replies -> must hit 2/2 then stop!
          return { content: `Still explaining attempt ${round} without structured format.`, finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Fix app.py so tests pass");
      const allMsgs = agent.visibleMessages().map((m) => String(m.content || ""));
      const persistentMsg = allMsgs.find((c) => c.includes("STOP EDITING"));
      assert(
        Boolean(persistentMsg && persistentMsg.includes("REFLECTION GATE")),
        "p0-3a [non-silent-refl]: PERSISTENT_FAILURE_FEEDBACK explicitly includes REFLECTION_REQUIRED when arming gate",
      );
      const reflAdvMsg = allMsgs.find((c) => c.includes("[reflection required]"));
      const contradictingAdv = allMsgs.some((c) => c.includes("Apply the fix immediately with a real edit or write tool call"));
      assert(
        Boolean(reflAdvMsg) && !contradictingAdv,
        `p0-3b [anti-catch22]: Advisory Mode asks for REFLECTION instead of demanding a blocked edit (reflAdv=${Boolean(reflAdvMsg)}, contradict=${contradictingAdv})`,
      );
      assert(
        round <= 8 && agent.turnOutcome === "unverified",
        `p0-3c [passive-read-no-reset]: passive read did NOT reset advisory redirect budget (rounds=${round}, outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 4) Progress-aware RoundFailureGuard credits monotonic passing-test growth ── */
    {
      assert(extractPassedCount(["stdout:\n18 passed, 1 failed in 0.4s"]) === 18, "p0-4a [parse-summary]: extracts pytest summary passed count");
      assert(extractPassedCount(["stdout:\n.................F\n=== FAILURES ==="]) === 17, "p0-4b [parse-dots]: extracts pytest -q dot progress count");
      assert(extractPassedCount(["stdout:\n1 failed in 0.1s"]) === null, "p0-4c [parse-none]: returns null when no passed count exists");

      const rf = new RoundFailureGuard();
      let stopped = false;
      // 14 consecutive failing rounds, but passedCount grows: 0 -> 4 -> 8 -> 11 -> 15 -> 17 -> 18 -> 20
      const milestones = [0, 4, 4, 8, 8, 11, 11, 15, 15, 17, 17, 18, 18, 20];
      for (let i = 0; i < milestones.length; i++) {
        const v = rf.observe(`s${i}`, true, false, `tests/test_nn.py::test_${i}|AssertionError`, true, true, milestones[i]);
        if (v.stop) stopped = true;
      }
      assert(
        !stopped,
        "p0-4d [monotonic-progress]: survives 14 failing rounds when passing-test count increases monotonically",
      );

      // Once passing count stalls at 20 on the SAME error, same-error ceiling still stops cleanly at 6
      let stallStopped = false;
      for (let i = 0; i < 6; i++) {
        const v = rf.observe(`stall${i}`, true, false, "tests/test_nn.py::test_xor|AssertionError", true, true, 20);
        if (v.stop) stallStopped = true;
      }
      assert(
        stallStopped,
        "p0-4e [stall-still-stops]: once passing count stops growing on same error, ceiling still stops cleanly",
      );
    }

    /* ── 5) Dup-skip / verbatim-prose loop breaker triggers perturbation & bounded stop ── */
    {
      const caseDir = path.join(ws, "dup-loop");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);
      const tFile = path.join(caseDir, "sample.py");
      fs.writeFileSync(tFile, "def generate_xor_data():\n    return 1\n", "utf8");

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 20 }, ui);
      let tempNudges = [];
      let round = 0;
      const repeatedProse =
        "The loss is stuck around 0.49 after 1000 epochs — the network is not learning XOR properly with this architecture.";
      agent.provider = {
        suppressThinkingForNextRequest() {},
        setTemperatureForNextRequest(t) { tempNudges.push(t); },
        resetOneShots() {},
        chatTools: async () => {
          round++;
          return {
            content: repeatedProse,
            finishReason: "tool_calls",
            toolCalls: [{ id: `g${round}`, name: "grep", args: { pattern: "generate_xor_data", path: tFile } }],
          };
        },
      };

      await agent.run("Investigate sample.py and fix XOR");
      assert(
        tempNudges.some((t) => t >= 0.5),
        `p0-5a [anti-loop-temp]: repeated verbatim/dup-blocked loop nudges temperature (nudges=${JSON.stringify(tempNudges)})`,
      );
      assert(
        ui.warns.some((w) => /repeated identical blocked\/echo round/i.test(w)) && round <= 7 && agent.turnOutcome === "unverified",
        `p0-5b [loop-stop]: dup/verbatim loop breaks cleanly within <=7 rounds instead of looping forever (rounds=${round}, outcome=${agent.turnOutcome})`,
      );
    }

    /* ── 6) GoalAnchor preserves real project goal on UI Continue auto-resume prompt ── */
    {
      const s1 = rotateGoalAnchor(
        INITIAL_GOAL_STATE,
        "Build a complete, professional Neural Network Builder desktop application in Python",
        true,
        false,
      );
      const autoResume =
        "Continue from where you stopped. Do NOT repeat previously failed commands or conflicting package installs — first re-run the failing verification to check current disk state, identify the exact root cause, and apply one targeted fix.";
      assert(isResumePrompt(autoResume) === true, "p0-6a [isResume]: recognizes UI auto-resume prompt");
      const s2 = rotateGoalAnchor(s1, autoResume, true, false);
      assert(
        s2.primary === s1.primary && s2.unfinished.length === 0,
        `p0-6b [preserve-goal]: UI auto-resume preserves primary goal and does NOT demote it to unfinished (primary=${s2.primary})`,
      );
      const s3 = rotateGoalAnchor(s2, "Continue building the app by adding an OAuth2 login page", true, true);
      assert(
        s3.primary !== s2.primary && s3.primary.includes("OAuth2"),
        `p0-6c [real-new-task]: genuine new prompt starting with 'Continue building...' still rotates normally`,
      );
    }
  } finally {
    setWorkspace(prevCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nDeep RCA Phase 1 (P0) tests: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
