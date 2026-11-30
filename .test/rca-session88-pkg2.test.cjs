/* Package 2 (Session 88 RCA 2026-11-30) — Failure classification, domain-agnostic
 * persistent guard, reflection arming on terminal doom loops, and truthful
 * `verification-stalled` outcome (never mislabeled as `protocol-collapsed`). */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const { isNonFailureRefusal, roundHasFailureSig } = require("../dist/agent/evidence.js");
const { PERSISTENT_FAILURE_FEEDBACK } = require("../dist/agent/guards.js");
const { setWorkspace } = require("../dist/runtime.js");
const { EvidenceTracker } = require("../ui/evidence-card.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

function mkUi() {
  return {
    warns: [],
    reflections: 0,
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    warn(m) { this.warns.push(String(m)); },
    reflectionTriggered() { this.reflections++; },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 25,
  maxTokens: 6144,
  contextCharLimit: 200_000,
  nativeTools: true,
  supervisorGuards: true,
  goalAnchorV2: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg2-"));
  setWorkspace(cwd);

  // 1) isNonFailureRefusal excludes Windows POSIX syntax lint rejections
  const posixReject =
    "ERROR: REJECTED: head/tail -N is POSIX syntax — this command runs under Windows cmd.exe where it fails or mangles output, so it was NOT executed.\nValid cmd syntax: double quotes only.";
  assert(isNonFailureRefusal(posixReject) === true, "pkg2: POSIX linter rejection classified as non-failure refusal");
  assert(roundHasFailureSig([posixReject]) === false, "pkg2: POSIX linter rejection does not trip roundHasFailureSig");

  // 2) PERSISTENT_FAILURE_FEEDBACK is system-tagged and domain-agnostic (no FastAPI hardcoding)
  assert(
    PERSISTENT_FAILURE_FEEDBACK.startsWith("[system harness notice: automated guard, NOT user text]"),
    "pkg2: PERSISTENT_FAILURE_FEEDBACK clearly tagged as automated harness notice",
  );
  assert(
    !PERSISTENT_FAILURE_FEEDBACK.includes("FastAPI") && !PERSISTENT_FAILURE_FEEDBACK.includes("import app.main"),
    "pkg2: PERSISTENT_FAILURE_FEEDBACK has no hardcoded FastAPI/app.main bias",
  );

  // 3) 7 POSIX lint refusals NEVER fire STOP EDITING / persistent guard
  {
    const ui = mkUi();
    const agent = new Agent({ ...baseCfg }, ui);
    const realBash = agent.tools.get("bash");
    agent.tools.set("bash", {
      spec: realBash.spec,
      run: async () => ({ output: posixReject, meta: {} }),
    });
    let r = 0;
    agent.provider = {
      chatTools: async () => {
        r++;
        if (r <= 7) {
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: `rej_${r}`, name: "bash", args: { command: `echo ${r} | tail -5` } }],
          };
        }
        return { content: "Done checking.", finishReason: "stop", toolCalls: [] };
      },
    };
    await agent.run("Check logs");
    assert(
      !ui.warns.some((w) => w.includes("consecutive failing rounds")),
      "pkg2: 7 pre-execution POSIX lint rejections never falsely trigger persistent failure guard",
    );
  }

  // 4) 12 distinct failing terminal rounds → reflection armed at round 6, dynamic error digest injected,
  //    and stop outcome is `verification-stalled` (NOT `protocol-collapsed`!)
  {
    const ui = mkUi();
    const agent = new Agent({ ...baseCfg }, ui);
    const realBash = agent.tools.get("bash");
    agent.tools.set("bash", {
      spec: realBash.spec,
      run: async (args) => ({
        output: `stderr:\nFileNotFoundError: Could not find module 'libiconv.dll' (attempt ${args.command})\nexit code: 1 (FAILED)`,
        meta: {},
      }),
    });
    let r = 0;
    agent.provider = {
      chatTools: async () => {
        r++;
        return {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [{ id: `f_${r}`, name: "bash", args: { command: `python -c "attempt_${r}"` } }],
        };
      },
    };
    await agent.run("Fix QR decoding");
    assert(ui.reflections >= 1, `pkg2: reflection armed on terminal failure doom loop (got ${ui.reflections})`);
    const protoMsgs = agent.history.filter(
      (m) => m.role === "user" && m.content.includes("STOP EDITING. You have now failed MANY"),
    );
    assert(protoMsgs.length === 2, `pkg2: persistent feedback fired at 6 and 10 (got ${protoMsgs.length})`);
    assert(
      protoMsgs[0].content.includes("Observed recent errors in this session:") &&
        protoMsgs[0].content.includes("libiconv.dll"),
      "pkg2: persistent feedback enriched with actual observed error lines",
    );
    assert(
      agent.turnOutcome === "verification-stalled",
      `pkg2: 12-round failure stop reports verification-stalled, not protocol-collapsed (got ${agent.turnOutcome})`,
    );
  }

  // 5) EvidenceTracker handles `verification-stalled` cleanly
  {
    const t = new EvidenceTracker();
    t.feed({ type: "done", outcome: "verification-stalled", mode: "build" });
    const snap = t.snapshot();
    assert(snap.shouldShow === true, "pkg2: EvidenceTracker shows card on verification-stalled");
    assert(
      snap.cause && snap.cause.includes("repeated failures"),
      `pkg2: EvidenceTracker surfaces honest verification-stalled cause (${snap.cause})`,
    );
  }

  try { fs.rmSync(cwd, { recursive: true, force: true }); } catch {}
  console.log(`\nrca-session88-pkg2.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
