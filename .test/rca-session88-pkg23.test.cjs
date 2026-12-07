/* Session 88 Deep RCA Package 23 — Production Harness Fixes (P0-1, P0-2, P1-1, P1-2, P2-1):
 *   1) P0-1: One-shot `tool_choice: "required"` (with HTTP 400 self-heal) +
 *      Dropped-Tool-Call / Intent-Without-Action recovery BEFORE uiGate / Task Plan.
 *   2) P0-2: Throwaway debug scripts (`python _debug.py`, `_diag.py`, `_tmp.js`) NEVER clear
 *      `hadPriorFailure`/`pendingVerification` and NEVER pollute Task Plan files.
 *   3) P1-1: Anti-mimicking write compression stub warns `DO NOT copy this notice into write()`.
 *   4) P1-2: Local auto-probed endpoints (`n_ctx > 40960`, `contextTokens` unset) soft-cap
 *      compaction working window to 40,960 tokens while preserving `<= 32768`, explicit
 *      `contextTokens`, and cloud endpoints verbatim.
 *   5) P2-1: 3 consecutive 1-replacement edits to the same file without `replaceAll: true`
 *      emit a lightweight `replaceAll: true` tip. */
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { Agent, looksLikeDroppedActionIntent, isThrowawayScaffoldPath } = require("../dist/agent/agent.js");
const { OpenAIProvider } = require("../dist/providers/openai.js");
const {
  isThrowawayScriptProbe,
  reconcileRoundOutcome,
  reconcileVerificationSuccess,
} = require("../dist/agent/verification-ledger.js");
const { compressOldWriteCalls } = require("../dist/agent/round-context.js");
const { DEFAULTS } = require("../dist/config.js");
const { getCwd, setWorkspace } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
function check(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
}

function mkUi(warns = []) {
  return {
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    warn(m) { warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

(async () => {
  /* ── P0-1a: looksLikeDroppedActionIntent classifier ── */
  check(
    looksLikeDroppedActionIntent("I can see the remaining /books/add paths. Let me fix all of them at once."),
    "P0-1a: detects English dropped-action narration ('Let me fix...')",
  );
  check(
    looksLikeDroppedActionIntent("I need to update both templates to handle None ratings."),
    "P0-1a: detects 'I need to update...'",
  );
  check(
    looksLikeDroppedActionIntent("دعني أعدّل القالب الآن لإصلاح التقييم."),
    "P0-1a: detects Arabic dropped-action narration",
  );
  check(
    !looksLikeDroppedActionIntent("## Summary\nAll tests pass (22/22). You can run `python app.py`."),
    "P0-1a: does NOT falsely trigger on final markdown summaries",
  );
  check(
    !looksLikeDroppedActionIntent("Task completed — all tests pass and the website is ready to run."),
    "P0-1a: does NOT falsely trigger on completion wrap-ups",
  );

  /* ── P0-1b: OpenAIProvider one-shot tool_choice:"required" + HTTP 400 self-heal ── */
  const seenToolChoices = [];
  let rejectRequiredOnce = true;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body);
      seenToolChoices.push(parsed.tool_choice);
      if (parsed.tool_choice === "required" && rejectRequiredOnce) {
        rejectRequiredOnce = false;
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Unsupported value for tool_choice: required" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    // (i) Normal endpoint that accepts tool_choice:"required" (using distinct port/model key)
    const okProvider = new OpenAIProvider({
      ...DEFAULTS,
      baseURL: `http://127.0.0.1:${port}/v1`,
      model: "model-accepts-required",
      apiKey: "",
    });
    const dummyTools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: {} } } }];
    rejectRequiredOnce = false;
    okProvider.requireToolChoiceForNextRequest();
    await okProvider.chatTools([{ role: "user", content: "hi" }], dummyTools);
    await okProvider.chatTools([{ role: "user", content: "hi again" }], dummyTools);
    check(
      seenToolChoices[0] === "required" && seenToolChoices[1] === "auto",
      `P0-1b: requireToolChoiceForNextRequest sends 'required' ONCE then returns to 'auto' (${JSON.stringify(seenToolChoices)})`,
    );

    okProvider.requireToolChoiceForNextRequest();
    okProvider.resetOneShots();
    await okProvider.chatTools([{ role: "user", content: "after reset" }], dummyTools);
    check(
      seenToolChoices[2] === "auto",
      `P0-1b: resetOneShots clears pending requireToolOnce (${seenToolChoices[2]})`,
    );

    // (ii) Endpoint rejecting tool_choice:"required" with 400 -> auto-heals to "auto" immediately
    const healProvider = new OpenAIProvider({
      ...DEFAULTS,
      baseURL: `http://127.0.0.1:${port}/v1`,
      model: "model-rejects-required",
      apiKey: "",
    });
    rejectRequiredOnce = true;
    seenToolChoices.length = 0;
    healProvider.requireToolChoiceForNextRequest();
    const healed = await healProvider.chatTools([{ role: "user", content: "heal me" }], dummyTools);
    check(
      healed.content === "ok" && seenToolChoices[0] === "required" && seenToolChoices[1] === "auto",
      `P0-1b: 400 tool_choice rejection self-heals cleanly to 'auto' (${JSON.stringify(seenToolChoices)})`,
    );
    // Subsequent armed calls on that blocked endpoint stay on 'auto' without another 400
    seenToolChoices.length = 0;
    healProvider.requireToolChoiceForNextRequest();
    await healProvider.chatTools([{ role: "user", content: "stay auto" }], dummyTools);
    check(
      seenToolChoices.length === 1 && seenToolChoices[0] === "auto",
      `P0-1b: blocked endpoint stays on 'auto' on later calls (${JSON.stringify(seenToolChoices)})`,
    );
  } finally {
    server.close();
  }

  /* ── P0-1c: Agent intent-without-action interceptor arms required tool_choice BEFORE Task Plan ── */
  const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), "ca-pkg23-p01-"));
  const prevCwd = getCwd();
  setWorkspace(tmp1);
  try {
    const warns = [];
    const agent = new Agent({ ...DEFAULTS, nativeTools: true, plugins: { enabled: false } }, mkUi(warns));
    let requiredArmedCount = 0;
    let callIdx = 0;
    agent.provider = {
      requireToolChoiceForNextRequest() { requiredArmedCount++; },
      suppressThinkingForNextRequest() {},
      setTemperatureForNextRequest() {},
      resetOneShots() {},
      async listModels() { return ["mock"]; },
      async chatToolsStream() {
        callIdx++;
        if (callIdx === 1) {
          return {
            content: "",
            toolCalls: [{ id: "c1", name: "write", args: { path: "hello.py", content: "print('hi')\n" } }],
            finishReason: "tool_calls",
          };
        }
        if (callIdx === 2) {
          // Dropped tool call mid-task!
          return {
            content: "Let me edit hello.py to print hello world.",
            toolCalls: [],
            finishReason: "stop",
          };
        }
        if (callIdx === 3) {
          return {
            content: "",
            toolCalls: [{ id: "c2", name: "edit", args: { path: "hello.py", oldString: "hi", newString: "hello world" } }],
            finishReason: "tool_calls",
          };
        }
        return {
          content: "## Summary\nUpdated `hello.py` to print `hello world`.",
          toolCalls: [],
          finishReason: "stop",
        };
      },
    };
    await agent.run("Create hello.py and update its greeting");
    check(
      requiredArmedCount >= 1 &&
        warns.some((w) => w.includes("stated next action without a tool call")) &&
        fs.readFileSync(path.join(tmp1, "hello.py"), "utf8").includes("hello world"),
      `P0-1c: dropped action intent recovered via required tool_choice and landed edit (armed=${requiredArmedCount}, warns=${JSON.stringify(warns)})`,
    );
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(tmp1, { recursive: true, force: true });
  }

  /* ── P0-2: Throwaway debug scripts never clear red tests or pollute Task Plan ── */
  check(
    isThrowawayScriptProbe({ name: "bash", args: { command: "cd /d C:\\proj && python _debug.py 2>&1" } }),
    "P0-2a: python _debug.py recognized as throwaway probe",
  );
  check(
    isThrowawayScriptProbe({ name: "bash", args: { command: "python tests/_diag2.py" } }),
    "P0-2a: python tests/_diag2.py recognized as throwaway probe",
  );
  check(
    !isThrowawayScriptProbe({ name: "bash", args: { command: "python -m pytest tests/test_app.py -q" } }),
    "P0-2a: real pytest run is NOT treated as throwaway probe",
  );
  check(
    isThrowawayScaffoldPath("_debug.py") && isThrowawayScaffoldPath("tests/_diag.py") && !isThrowawayScaffoldPath("app.py"),
    "P0-2a: isThrowawayScaffoldPath matches _debug.py & _diag.py, excludes app.py",
  );

  const st = { lastRoundHadError: true, hadPriorFailure: true, pendingVerification: true };
  const debugCalls = [{ name: "bash", args: { command: "cd /d C:\\proj && python _debug.py 2>&1" } }];
  const debugOut = ["<mresult tool=\"bash\">\nstdout: flash=Invalid\nexit code: 0 (success)\n</mresult>"];
  reconcileRoundOutcome(st, { roundCalls: debugCalls, roundOutputs: debugOut, currentRoundFailed: false });
  const vres = reconcileVerificationSuccess(st, { roundCalls: debugCalls, roundOutputs: debugOut, supervisorGuards: true });
  check(
    st.hadPriorFailure === true && st.pendingVerification === true && vres.success === false,
    `P0-2b: python _debug.py exit 0 does NOT clear hadPriorFailure/pendingVerification (st=${JSON.stringify(st)}, vres=${vres.success})`,
  );

  // Task Plan must NOT record _debug.py when created
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "ca-pkg23-p02-"));
  setWorkspace(tmp2);
  try {
    const a2 = new Agent({ ...DEFAULTS, plugins: { enabled: false } }, mkUi());
    a2.setTaskState({ objective: "Build app", files: "app.py: created", nextStep: "Test", openIssue: "" });
    a2.updateTaskFileStatuses([path.join(tmp2, "_debug.py"), path.join(tmp2, "models.py")], "created");
    const filesStr = a2.getTaskState().files;
    check(
      !filesStr.includes("_debug.py") && filesStr.includes("models.py"),
      `P0-2c: _debug.py excluded from Task Plan while real files are tracked (files=${JSON.stringify(filesStr)})`,
    );
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  /* ── P1-1: Anti-mimicking write compression stub ── */
  const bigCode = "def hello():\n" + "    x = 1\n".repeat(400);
  const compressed = compressOldWriteCalls([
    { role: "assistant", content: "", toolCalls: [{ id: "w1", name: "write", args: { path: "app.py", content: bigCode } }] },
    { role: "tool", tool_call_id: "w1", content: "Created app.py (401 lines)" },
    { role: "user", content: "next" },
    { role: "assistant", content: "ok" },
  ]);
  const stub = compressed[0].toolCalls[0].args.content;
  check(
    stub.includes("omitted from older turn") &&
      stub.includes("DO NOT copy this notice into write()") &&
      stub.split("\n")[0].length < 200,
    `P1-1: write stub includes anti-copy warning and stays compact (${stub.split("\n")[0]})`,
  );

  /* ── P1-2: Local auto-probed soft-cap at 40,960 tokens ── */
  const aLocal64k = new Agent({ ...DEFAULTS, baseURL: "http://localhost:8080/v1", contextTokens: null, plugins: { enabled: false } }, mkUi());
  aLocal64k.serverCtxTokens = 65536;
  const aLocal40k = new Agent({ ...DEFAULTS, baseURL: "http://localhost:8080/v1", contextTokens: null, plugins: { enabled: false } }, mkUi());
  aLocal40k.serverCtxTokens = 40960;
  const aLocalExplicit64k = new Agent({ ...DEFAULTS, baseURL: "http://localhost:8080/v1", contextTokens: 65536, plugins: { enabled: false } }, mkUi());
  aLocalExplicit64k.serverCtxTokens = 65536;
  const aLocal32k = new Agent({ ...DEFAULTS, baseURL: "http://localhost:8080/v1", contextTokens: null, plugins: { enabled: false } }, mkUi());
  aLocal32k.serverCtxTokens = 32768;
  check(
    aLocal64k.tokenBudget() === aLocal40k.tokenBudget() &&
      aLocalExplicit64k.tokenBudget() > aLocal64k.tokenBudget() &&
      aLocal32k.tokenBudget() < aLocal40k.tokenBudget(),
    `P1-2: auto-probed 64k local soft-caps to 40k (${aLocal64k.tokenBudget()}), explicit 64k honored (${aLocalExplicit64k.tokenBudget()}), 32k untouched (${aLocal32k.tokenBudget()})`,
  );

  /* ── P2-1: replaceAll tip after 3 consecutive 1-replacement edits to the same file ── */
  const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), "ca-pkg23-p21-"));
  setWorkspace(tmp3);
  try {
    fs.writeFileSync(path.join(tmp3, "routes.py"), "a = '/books/1'\nb = '/books/2'\nc = '/books/3'\n", "utf8");
    const a3 = new Agent({ ...DEFAULTS, plugins: { enabled: false } }, mkUi());
    const outs = [];
    for (const n of ["1", "2", "3"]) {
      const roundOut = [];
      await a3.execToolCall(
        { id: `e${n}`, name: "edit", args: { path: "routes.py", oldString: `/books/${n}`, newString: `/book/${n}` } },
        0,
        roundOut,
        true,
      );
      outs.push(roundOut[0] || "");
    }
    check(
      !outs[0].includes("replaceAll: true") &&
        !outs[1].includes("replaceAll: true") &&
        outs[2].includes("replaceAll: true"),
      `P2-1: replaceAll tip appears on 3rd consecutive single-replacement edit to same file`,
    );
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(tmp3, { recursive: true, force: true });
  }

  console.log(`\nrca-session88-pkg23: ${pass} passed, ${fail} failed`);
  assert.strictEqual(fail, 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
