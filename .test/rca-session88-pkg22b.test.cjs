/* Package 22 Phase B (TDD RED -> GREEN):
 * Deep RCA fixes for the 80-minute team_tracker_final failure loop:
 *  1. Lowered Red-Phase failure ceilings (`RoundFailureGuard` in guards.ts):
 *     - Same-error `failStreak` stops at 6 (was 12).
 *     - Progressive `totalFailStreak` stops at 10 (was 20).
 *     - Diagnostic-first feedback (`PERSISTENT_FAILURE_FEEDBACK`) fires early at 4 attempts.
 *     - Mandatory negative test: Agent stops at 10 distinct failing rounds with a clear
 *       user-facing warning + `verification-stalled` outcome (NOT silent `max-iterations`).
 *  2. Narrow single-test guard (`agent.ts`):
 *     - Passing a narrow single test (`pytest file.py::test_x` or `-k`) while other test
 *       files remain failed MUST NOT reset `totalFailStreak`.
 *     - Passing the full broad test suite (`pytest tests/`) with zero remaining failed
 *       test files resets `totalFailStreak` cleanly.
 *  3. `extractErrorFingerprint` hardening (`guards.ts`):
 *     - Excludes `=== warnings summary ===` completely (never poisoned by `app/main.py:13`).
 *     - Produces the EXACT same canonical fingerprint for `--tb=short` and `--tb=long`
 *       outputs of the same test failure (eliminating Ping-Pong resets).
 *  4. `pushToolResult` (`testMode`) smart truncation (`agent.ts`):
 *     - Strips noisy `warnings summary` / `PytestDeprecationWarning` boilerplate before
 *       truncating, and preserves middle `ERROR at setup of ...` + workspace project
 *       frames (`tests/conftest.py`, `app/...`) so the root cause is never amputated.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const {
  RoundFailureGuard,
  PERSISTENT_FAILURE_FEEDBACK,
  extractErrorFingerprint,
} = require("../dist/agent/guards.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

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

function mkUi() {
  return {
    warns: [],
    statuses: [],
    errors: [],
    assistantStreamStart() {
      return { onDelta() {}, end() {} };
    },
    toolStarted() {},
    toolStatus(m) {
      this.statuses.push(String(m));
    },
    toolDone() {},
    toolError(name, err) {
      this.errors.push(`${name}: ${err}`);
    },
    warn(m) {
      this.warns.push(String(m));
    },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 40,
  nativeTools: true,
  adaptiveThinking: false,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg22b-"));
  setWorkspace(ws);

  try {
    /* ── 1) Unit: RoundFailureGuard lowered ceilings (failStreak=6, totalFailStreak=10, diagnostic@4) ── */
    {
      const rfSame = new RoundFailureGuard();
      let diagAt4 = false;
      let stoppedBefore6 = false;
      let rv6 = null;
      for (let i = 1; i <= 6; i++) {
        const rv = rfSame.observe("sameSig_" + i, true, false, "tests/test_users.py::test_del|IntegrityError");
        if (i === 4 && !rv.stop && rv.events.some((e) => e.type === "inject" && e.text === PERSISTENT_FAILURE_FEEDBACK)) {
          diagAt4 = true;
        }
        if (i < 6 && rv.stop) stoppedBefore6 = true;
        if (i === 6) rv6 = rv;
      }
      assert(
        diagAt4 === true,
        `pkg22b [ceiling-diag-4]: diagnostic-first feedback fires at attempt 4 (got=${diagAt4})`,
      );
      assert(
        !stoppedBefore6 && rv6 && rv6.stop === true && rv6.events.some((e) => /6 consecutive/i.test(e.text)),
        `pkg22b [ceiling-same-6]: same-error failStreak stops strictly at 6 with clear warning (stop=${rv6?.stop}, warns=${JSON.stringify(rv6?.events)})`,
      );

      const rfProg = new RoundFailureGuard();
      let stoppedBefore10 = false;
      let rv6Prog = null;
      let rv10 = null;
      for (let i = 1; i <= 10; i++) {
        const rv = rfProg.observe("progSig_" + i, true, false, `tests/test_mod_${i}.py::test_${i}|AssertionError`);
        if (i === 6) rv6Prog = rv;
        if (i < 10 && rv.stop) stoppedBefore10 = true;
        if (i === 10) rv10 = rv;
      }
      assert(
        rv6Prog && !rv6Prog.stop,
        `pkg22b [ceiling-prog-6]: distinct progressive errors survive past round 6 (stop=${rv6Prog?.stop})`,
      );
      assert(
        !stoppedBefore10 && rv10 && rv10.stop === true && rv10.events.some((e) => /10 consecutive/i.test(e.text)),
        `pkg22b [ceiling-prog-10]: progressive totalFailStreak stops strictly at 10 with clear warning (stop=${rv10?.stop}, warns=${JSON.stringify(rv10?.events)})`,
      );
    }

    /* ── 2) Mandatory Negative Test: Agent stops at 10 failing rounds with clear user message (NOT silent max-iterations) ── */
    {
      const caseDir = path.join(ws, "agent-stop-10");
      fs.mkdirSync(caseDir, { recursive: true });
      setWorkspace(caseDir);

      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, maxIterations: 40 }, ui);
      let failCall = 0;
      const realBash = agent.tools.get("bash");
      agent.tools.set("bash", {
        spec: realBash.spec,
        run: async () => {
          failCall++;
          return {
            output: `stdout:\nFAILED tests/test_mod_${failCall}.py::test_case_${failCall} - AssertionError: assert 403 == 201\n1 failed in 0.1s\nexit code: 1 (FAILED)`,
          };
        },
      });

      let round = 0;
      agent.provider = {
        suppressThinkingForNextRequest() {},
        chatTools: async () => {
          round++;
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [
              { id: `b${round}`, name: "bash", args: { command: `python -m pytest tests/test_mod_${round}.py -q` } },
            ],
          };
        },
      };

      await agent.run("Run pytest and fix all failures");
      const hasClearStopWarn = ui.warns.some((w) => /10 consecutive failing rounds/i.test(w));
      assert(
        round === 10 && agent.turnOutcome === "verification-stalled" && hasClearStopWarn,
        `pkg22b [neg-agent-stop-10]: Agent stops at exactly 10 failing rounds with verification-stalled & clear user warning (rounds=${round}, outcome=${agent.turnOutcome}, warns=${JSON.stringify(ui.warns)})`,
      );
    }

    /* ── 3) Narrow Single-Test Guard: narrow pass MUST NOT reset totalFailStreak; full-suite green DOES reset ── */
    {
      // 3a) Narrow pass while another test file is still red does NOT reset totalFailStreak (4 + narrow pass + 6 = 10 -> STOP!)
      const caseDirA = path.join(ws, "narrow-no-reset");
      fs.mkdirSync(caseDirA, { recursive: true });
      setWorkspace(caseDirA);

      const uiA = mkUi();
      const agentA = new Agent({ ...baseCfg, maxIterations: 40 }, uiA);
      const realBashA = agentA.tools.get("bash");
      let callA = 0;
      agentA.tools.set("bash", {
        spec: realBashA.spec,
        run: async (args) => {
          callA++;
          const cmd = String(args.command || "");
          if (cmd.includes("::test_login")) {
            return { output: "stdout:\n1 passed in 0.1s\nexit code: 0 (success)" };
          }
          return {
            output: `stdout:\nFAILED tests/test_auth.py::test_auth_${callA} - AssertionError\nFAILED tests/test_users.py::test_user_${callA} - IntegrityError\n2 failed in 0.2s\nexit code: 1 (FAILED)`,
          };
        },
      });

      let rA = 0;
      agentA.provider = {
        suppressThinkingForNextRequest() {},
        chatTools: async () => {
          rA++;
          if (rA === 5) {
            // Narrow single-test passes while test_users.py is still failed!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `n${rA}`, name: "bash", args: { command: "python -m pytest tests/test_auth.py::test_login -q" } }],
            };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `b${rA}`, name: "bash", args: { command: `python -m pytest tests/ -v --tb=short -k case${rA}` } }],
          };
        },
      };

      await agentA.run("Fix tests/test_auth.py and tests/test_users.py");
      assert(
        rA === 11 && agentA.turnOutcome === "verification-stalled",
        `pkg22b [narrow-no-reset]: narrow single-test pass at R5 does NOT reset totalFailStreak; stops at R11 (4 + 6 = 10 fails) (rounds=${rA}, outcome=${agentA.turnOutcome})`,
      );

      // 3b) Full broad test suite passing DOES reset totalFailStreak cleanly!
      const caseDirB = path.join(ws, "broad-resets");
      fs.mkdirSync(caseDirB, { recursive: true });
      setWorkspace(caseDirB);

      const uiB = mkUi();
      const agentB = new Agent({ ...baseCfg, maxIterations: 40 }, uiB);
      const realBashB = agentB.tools.get("bash");
      let callB = 0;
      agentB.tools.set("bash", {
        spec: realBashB.spec,
        run: async (args) => {
          callB++;
          const cmd = String(args.command || "");
          if (cmd === "python -m pytest tests/ -q") {
            return { output: "stdout:\n38 passed in 0.5s\nexit code: 0 (success)" };
          }
          return {
            output: `stdout:\nFAILED tests/test_mod_${callB}.py::test_err_${callB} - AssertionError\n1 failed in 0.1s\nexit code: 1 (FAILED)`,
          };
        },
      });

      let rB = 0;
      agentB.provider = {
        suppressThinkingForNextRequest() {},
        chatTools: async () => {
          rB++;
          if (rB === 5) {
            // Broad full suite passes -> resets totalFailStreak to 0!
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `g${rB}`, name: "bash", args: { command: "python -m pytest tests/ -q" } }],
            };
          }
          if (rB >= 12) {
            // Stop cleanly after proving 6 fresh failures post-green (4 + 6 = 10 if NOT reset, but only 6 since reset!)
            return { content: "Done checking.", finishReason: "stop", toolCalls: [] };
          }
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `f${rB}`, name: "bash", args: { command: `python -m pytest tests/test_mod_${rB}.py -q` } }],
          };
        },
      };

      await agentB.run("Run tests");
      assert(
        rB >= 12 && agentB.turnOutcome !== "verification-stalled",
        `pkg22b [broad-green-resets]: full broad test suite pass resets totalFailStreak so 6 fresh distinct failures after green do not hit old 10-cap (rounds=${rB}, outcome=${agentB.turnOutcome})`,
      );
    }

    /* ── 4) extractErrorFingerprint: strip warnings summary & parity between --tb=short and --tb=long ── */
    {
      const tbShortOut = [
        "============================= test session starts =============================",
        "tests/test_users.py::test_user_cannot_delete_user ERROR",
        "=================================== ERRORS ====================================",
        "____________ ERROR at setup of test_user_cannot_delete_user ___________________",
        "tests/conftest.py:99: in regular_user",
        "    await db_session.flush()",
        "E   sqlalchemy.exc.IntegrityError: (sqlite3.IntegrityError) UNIQUE constraint failed: users.username",
        "============================== warnings summary ===============================",
        "app\\main.py:13",
        "  C:\\ws\\app\\main.py:13: DeprecationWarning: on_event is deprecated, use lifespan event handlers instead.",
        "    @app.on_event(\"startup\")",
        "=========================== short test summary info ===========================",
        "ERROR tests/test_users.py::test_user_cannot_delete_user - sqlalchemy.exc.IntegrityError: (sqlite3.IntegrityError) UNIQUE constraint failed: users.username",
        "================== 38 passed, 53 warnings, 1 error in 9.40s ===================",
        "exit code: 1 (FAILED)",
      ].join("\n");

      const tbLongOut = [
        "============================= test session starts =============================",
        "=================================== ERRORS ====================================",
        "____________ ERROR at setup of test_user_cannot_delete_user ___________________",
        "tests/conftest.py:99: in regular_user",
        "    await db_session.flush()",
        "E   sqlalchemy.exc.IntegrityError: (sqlite3.IntegrityError) UNIQUE constraint failed: users.username",
        "site-packages\\sqlalchemy\\orm\\session.py:4345: in _cleanup",
        "    except AttributeError: pass",
        "============================== warnings summary ===============================",
        "app\\main.py:13",
        "  C:\\ws\\app\\main.py:13: DeprecationWarning: on_event is deprecated",
        "    @app.on_event(\"startup\")",
        "site-packages\\pytest_asyncio\\plugin.py:208: PytestDeprecationWarning: asyncio_default_fixture_loop_scope is unset",
        "=========================== short test summary info ===========================",
        "ERROR tests/test_users.py::test_user_cannot_delete_user - sqlalchemy.exc.IntegrityError: (sqlite3.IntegrityError) UNIQUE constraint failed: users.username",
        "======================== 8 warnings, 1 error in 0.61s =========================",
        "exit code: 1 (FAILED)",
      ].join("\n");

      const fpShort = extractErrorFingerprint([tbShortOut]);
      const fpLong = extractErrorFingerprint([tbLongOut]);

      assert(
        !fpShort.includes("main.py:13") && !fpLong.includes("main.py:13"),
        `pkg22b [fp-no-warnings]: warnings summary excluded — neither fingerprint is poisoned by app/main.py:13 (short=${fpShort}, long=${fpLong})`,
      );
      assert(
        fpShort === fpLong && fpShort.includes("test_user_cannot_delete_user") && fpShort.includes("IntegrityError"),
        `pkg22b [fp-short-long-parity]: --tb=short and --tb=long produce IDENTICAL canonical fingerprint (short=${fpShort}, long=${fpLong})`,
      );
    }

    /* ── 5) pushToolResult (testMode): preserves ERROR at setup of ... and workspace frames under >12k truncation ── */
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg }, ui);

      const leadingWarnings = Array.from(
        { length: 45 },
        (_, i) =>
          `C:\\Python312\\Lib\\site-packages\\pytest_asyncio\\plugin.py:208: PytestDeprecationWarning: warning block #${i} asyncio_default_fixture_loop_scope is unset.`,
      ).join("\n");

      const middleRealFailure = [
        "=================================== ERRORS ====================================",
        "____________ ERROR at setup of test_user_cannot_delete_user ___________________",
        "tests/test_users.py:23: in test_user_cannot_delete_user",
        "    async def test_user_cannot_delete_user(client, user_token, user_user):",
        "tests/conftest.py:163: in <module>",
        "    user_user = regular_user",
        "tests/conftest.py:99: in regular_user",
        "    await db_session.flush()",
        "E   sqlalchemy.exc.IntegrityError: (sqlite3.IntegrityError) UNIQUE constraint failed: users.username",
      ].join("\n");

      const libNoise = Array.from(
        { length: 120 },
        (_, i) => `C:\\Python312\\Lib\\site-packages\\sqlalchemy\\engine\\base.py:${1000 + i}: in _exec_single_context\n    return context`,
      ).join("\n");

      const trailingWarnings = [
        "============================== warnings summary ===============================",
        ...Array.from(
          { length: 65 },
          (_, i) =>
            `app\\main.py:13: DeprecationWarning: on_event is deprecated (#${i}) — use lifespan event handlers instead.\n    return self.router.on_event(event_type)`,
        ),
        "=========================== short test summary info ===========================",
        "ERROR tests/test_users.py::test_user_cannot_delete_user - sqlalchemy.exc.Inte...",
        "======================== 8 warnings, 1 error in 0.61s =========================",
        "exit code: 1 (FAILED)",
      ].join("\n");

      const hugePytestOut = [leadingWarnings, middleRealFailure, libNoise, trailingWarnings].join("\n");
      assert(hugePytestOut.length > 15_000, `pkg22b [trunc-setup]: synthetic pytest output exceeds 15k chars (len=${hugePytestOut.length})`);

      agent.pushToolResult("bash", hugePytestOut, true);
      const stored = String(agent.history[agent.history.length - 1]?.content || "");

      assert(
        stored.includes("ERROR at setup of test_user_cannot_delete_user"),
        `pkg22b [trunc-keep-setup-error]: testMode truncation preserves 'ERROR at setup of ...' header (len=${stored.length})`,
      );
      assert(
        stored.includes("tests/conftest.py:163") && stored.includes("user_user = regular_user") && stored.includes("tests/conftest.py:99"),
        `pkg22b [trunc-keep-project-frames]: testMode truncation preserves workspace project frames & fixture cause (len=${stored.length})`,
      );
      assert(
        stored.includes("exit code: 1 (FAILED)") && stored.includes("UNIQUE constraint failed: users.username"),
        `pkg22b [trunc-keep-exit-and-cause]: testMode truncation preserves final exit code and root IntegrityError cause`,
      );
    }
  } finally {
    setWorkspace(prev);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nPackage 22 Phase B: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})();
