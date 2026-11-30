/* Package 1 (Session 88 RCA 2026-11-30) — Thinking-cap escalation ladder &
 * grounded diagnostic continuity:
 * 1) Cut #1 suppresses thinking for 1 retry round (existing contract).
 * 2) Cut #2 (even after intermediate tool rounds reset lengthStreak) escalates
 *    to 4 suppressed rounds + injects deduplicated [thinking-cap recovery] with
 *    recent failure digest so the model does not repeat disproved paths.
 * 3) Cut #3+ arms sticky thinking suppression until a green verification lands
 *    (or the next user turn starts), ending 4×50s ping-pong loops.
 * 4) Warning text preserves "(round 1/5)" substring while reporting cut #N. */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

function mkUi() {
  return {
    warns: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B-UD-IQ4_XS.gguf",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 30,
  maxTokens: 6144,
  nativeMaxTokens: 8192,
  contextCharLimit: 200_000,
  nativeTools: true,
  supervisorGuards: true,
  goalAnchorV2: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg1-"));
  setWorkspace(cwd);

  // Scenario: 3 non-consecutive length cuts separated by tool calls (mimics session 88 r26/r32/r36/r39)
  // After cut #1 → 1 suppressed call.
  // After cut #2 → 4 suppressed calls + grounded failure digest ("libiconv.dll").
  // After cut #3 → sticky suppression across 6+ rounds until green pytest clears it!
  const ui = mkUi();
  const agent = new Agent({ ...baseCfg }, ui);

  // Stub bash tool so tests are deterministic and fast
  const realBash = agent.tools.get("bash");
  agent.tools.set("bash", {
    spec: realBash.spec,
    run: async (args) => {
      const cmd = String(args.command || "");
      if (cmd.includes("pyzbar")) {
        return {
          output: "stderr:\nFileNotFoundError: Could not find module 'libiconv.dll' (or one of its dependencies).\nexit code: 1 (FAILED)",
          meta: {},
        };
      }
      if (cmd.includes("pytest")) {
        return {
          output: "stdout:\n22 passed in 0.42s\nexit code: 0 (success)",
          meta: {},
        };
      }
      return { output: "stdout:\nok\nexit code: 0 (success)", meta: {} };
    },
  });

  let reqIdx = 0;
  let nextSuppressed = false;
  const suppressedByReq = [];
  let recoveryNoteSeen = "";

  // Scripted requests:
  // 1: plan + bash failing with libiconv.dll
  // 2: length cut #1 → next req (#3) MUST be suppressed
  // 3: bash ok (resets lengthStreak=0; consumes cut #1's single suppress)
  // 4: length cut #2 → next 4 reqs (#5,#6,#7,#8) MUST be suppressed + recovery digest injected
  // 5..8: bash ok (4 suppressed rounds)
  // 9: NOT suppressed → triggers length cut #3 → sticky suppression ON
  // 10..15: 6 rounds of bash ok — ALL MUST stay suppressed (no ping-pong!)
  // 16: green pytest (exit 0) — clears sticky suppression!
  // 17: final reply — MUST NOT be suppressed after green verification
  agent.provider = {
    suppressThinkingForNextRequest() { nextSuppressed = true; },
    chatTools: async (msgs) => {
      reqIdx++;
      const wasSuppressed = nextSuppressed;
      nextSuppressed = false;
      suppressedByReq.push({ req: reqIdx, suppressed: wasSuppressed });

      if (reqIdx === 5) {
        const rec = [...msgs].reverse().find((m) => m.content && m.content.includes("[thinking-cap recovery]"));
        recoveryNoteSeen = rec ? rec.content : "";
      }

      if (reqIdx === 1) {
        return {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [
            { id: "p1", name: "plan", args: { objective: "Fix QR decoder", files: "app.py: pending", next_step: "Diagnose" } },
            { id: "b1", name: "bash", args: { command: "python -c \"import pyzbar\"" } },
          ],
        };
      }
      if (reqIdx === 2 || reqIdx === 4 || reqIdx === 9) {
        return { content: "", finishReason: "length", toolCalls: [] };
      }
      if (reqIdx === 16) {
        return {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [{ id: "t_green", name: "bash", args: { command: "python -m pytest -q" } }],
        };
      }
      if (reqIdx >= 17) {
        return { content: "All 22 tests pass.", finishReason: "stop", toolCalls: [] };
      }
      return {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [{ id: `b_${reqIdx}`, name: "bash", args: { command: `echo step_${reqIdx}` } }],
      };
    },
  };

  await agent.run("Fix the QR decoder tests");

  const byReq = Object.fromEntries(suppressedByReq.map((r) => [r.req, r.suppressed]));
  assert(byReq[3] === true, `pkg1: cut #1 suppressed immediate retry req #3 (got ${byReq[3]})`);
  assert(byReq[4] === false, `pkg1: cut #1 did not suppress req #4 (got ${byReq[4]})`);

  assert(
    byReq[5] === true && byReq[6] === true && byReq[7] === true && byReq[8] === true,
    `pkg1: cut #2 suppressed next 4 rounds #5..#8 (got ${[5, 6, 7, 8].map((k) => byReq[k]).join(",")})`,
  );
  assert(byReq[9] === false, `pkg1: cut #2 released suppression at req #9 (got ${byReq[9]})`);

  assert(
    [10, 11, 12, 13, 14, 15, 16].every((k) => byReq[k] === true),
    `pkg1: cut #3 kept thinking sticky-suppressed across 7 rounds #10..#16 until green verify`,
  );
  assert(byReq[17] === false, `pkg1: green verification cleared sticky suppression for req #17 (got ${byReq[17]})`);

  assert(
    recoveryNoteSeen.includes("[thinking-cap recovery]") && recoveryNoteSeen.includes("libiconv.dll"),
    `pkg1: recovery note grounded in recent failure digest (libiconv.dll)`,
  );

  assert(
    ui.warns.some((w) => w.includes("generation cap cut the analysis (round 1/5) — retrying with thinking disabled")),
    "pkg1: cut #1 warning keeps exact legacy substring",
  );
  assert(
    ui.warns.some((w) => w.includes("cut #2 this turn") && w.includes("next 4 rounds")),
    "pkg1: cut #2 warning reports real cut count & 4-round window",
  );
  assert(
    ui.warns.some((w) => w.includes("cut #3 this turn") && w.includes("until verification passes")),
    "pkg1: cut #3 warning reports sticky suppression until verification passes",
  );

  try { fs.rmSync(cwd, { recursive: true, force: true }); } catch {}
  console.log(`\nrca-session88-pkg1.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
