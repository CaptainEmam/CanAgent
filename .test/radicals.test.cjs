/* ── RADICAL ARCHITECTURAL FIXES VERIFICATION SUITE ── */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Agent } = require("../dist/agent/agent.js");
const { TOOLS } = require("../dist/tools/index.js");
const { OpenAIProvider } = require("../dist/providers/openai.js");
const { decodeGemmaText } = require("../dist/gemma.js");
const { decodeHarmonyText } = require("../dist/harmony.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const mkUi = () => ({
  warns: [],
  started: [],
  done: [],
  errors: [],
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted(n, a) { this.started.push({ n, a }); },
  toolStatus() {},
  toolDone(n, a) { this.done.push({ n, a }); },
  toolError(n, err) { this.errors.push({ n, err }); },
  warn(m) { this.warns.push(m); },
  approveTool: async () => true,
  renderMarkdown() {},
});

const baseCfg = {
  model: "C:\\Users\\Dev\\Downloads\\ABDM\\gemma-4-26B-A4B-it-abliterated.Q4_K_M.gguf",
  baseURL: "http://127.0.0.1:9999",
  apiKey: "",
  maxIterations: 8,
  requestTimeoutMs: 300_000,
  maxTokens: null,
  contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" },
  autoSession: false,
  workspace: "",
};

(async () => {
  // 1. Sampling cleanliness: repeatPenalty 1.0 and minP 0 are NOT sent as penalties
  {
    const p = new OpenAIProvider({ ...baseCfg, repeatPenalty: 1.0, minP: 0 });
    const bodyStr = p["body"]([{ role: "user", content: "test" }], false);
    const body = JSON.parse(bodyStr);
    // DEEP AUDIT P2-3 (2026-11-04): neutral values are INTENT — they must
    // REACH the server to disable its UI samplers (the old omission let
    // Kobold quietly re-apply rep-pen/min-p).
    assert(body.rep_pen === 1.0, "sampling: repeatPenalty: 1.0 (neutral) is SENT as rep_pen 1");
    assert(body.min_p === 0, "sampling: minP: 0 (neutral) is SENT as min_p 0");
    assert(body.temperature === 0.2, "sampling: default coding temperature is 0.2");
  }

  // 2. Targeted edit: whitespace / indentation mismatch now AUTO-APPLIES
  // (session 06/11 RCA: every mismatch was an error round — the match itself
  // was proven, so the edit lands instead of lecturing). A genuinely
  // different oldString still errors with the closest-match hint.
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-edit-ws-"));
    const filePath = path.join(tmp, "app.js");
    fs.writeFileSync(filePath, "function step() {\n    const x = 10;\n    return x;\n}\n", "utf8");
    const editTool = TOOLS.find((t) => t.spec.name === "edit");

    // 2a. whitespace-only difference → APPLIED, not an error
    const res = await editTool.run(
      { path: filePath, oldString: "function step() {\n  const x = 10;\n  return x;\n}", newString: "function step() {}" },
      { cwd: tmp, approve: async () => true, status: () => {} },
    );
    assert(res.output.includes("whitespace auto-corrected"), "edit: whitespace mismatch AUTO-APPLIED (no burned round)");
    const after = fs.readFileSync(filePath, "utf8");
    assert(after.includes("function step() {}"), "edit: auto-applied content really written");

    // 2b. oldString that does NOT exist even modulo whitespace → closest-match error
    fs.writeFileSync(filePath, "function step() {\n    const x = 10;\n    return x;\n}\n", "utf8");
    let errCaught = "";
    try {
      await editTool.run(
        { path: filePath, oldString: "function other() {\n  const y = 99;\n  return y;\n}", newString: "x" },
        { cwd: tmp, approve: async () => true, status: () => {} },
      );
    } catch (e) {
      errCaught = e.message;
    }
    assert(errCaught.includes("oldString not found"), "edit: genuinely-missing oldString still errors");
    assert(errCaught.includes("Closest matching section") || errCaught.includes("Read the file again"), "edit: error carries recovery guidance");

    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 3. Targeted edit error: closest matching lines when text does not match verbatim
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-edit-close-"));
    const filePath = path.join(tmp, "physics.js");
    fs.writeFileSync(filePath, "class Engine {\n  update(dt) {\n    this.step(dt);\n  }\n}\n", "utf8");
    const editTool = TOOLS.find((t) => t.spec.name === "edit");

    let errCaught = "";
    try {
      await editTool.run(
        { path: filePath, oldString: "  update(deltaTime) {\n    this.step();\n  }", newString: "// empty" },
        { cwd: tmp, approve: async () => true, status: () => {} },
      );
    } catch (e) {
      errCaught = e.message;
    }
    assert(errCaught.includes("Closest matching section"), "edit: returns closest matching section when line content differs");
    assert(errCaught.includes("update(dt)"), "edit: closest section displays real file content");

    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 4. Clean separation of architecture
  {
    const gemmaAgent = new Agent({ ...baseCfg, model: "gemma-4-26b-it" }, mkUi());
    assert(gemmaAgent.gemmaModel === true && gemmaAgent.harmonyModel === false, "separation: Gemma recognized as gemmaModel");
    assert(gemmaAgent["harmonyFamily"] === false, "separation: Gemma harmonyFamily is FALSE (not mixed with harmony)");
    assert(gemmaAgent["gemmaFamily"] === true, "separation: Gemma gemmaFamily is TRUE");
    assert(gemmaAgent["supervisorGuards"] === true, "separation: Gemma carries supervisorGuards");

    const harmonyAgent = new Agent({ ...baseCfg, model: "gpt-oss-20b-F16" }, mkUi());
    assert(harmonyAgent.harmonyModel === true && harmonyAgent.gemmaModel === false, "separation: gpt-oss recognized as harmonyModel");
    assert(harmonyAgent["harmonyFamily"] === true, "separation: gpt-oss harmonyFamily is TRUE");
    assert(harmonyAgent["gemmaFamily"] === false, "separation: gpt-oss gemmaFamily is FALSE");
    assert(harmonyAgent["supervisorGuards"] === true, "separation: gpt-oss carries supervisorGuards");
  }

  // 5. Clean plan tool output: no anchor dump into tool result
  {
    const ui = mkUi();
    const agent = new Agent({ ...baseCfg }, ui);
    agent.provider = {
      chatToolsStream: async () => ({
        content: "",
        finishReason: "tool_calls",
        toolCalls: [{ id: "p1", name: "plan", args: { objective: "build sat engine", files: "engine.js: creating", next_step: "implement sat" } }],
      }),
    };
    // run 1 round
    let planResultText = "";
    const origPush = agent["pushToolResult"].bind(agent);
    agent["pushToolResult"] = (name, out, test, nat) => {
      if (name === "plan") planResultText = out;
      origPush(name, out, test, nat);
    };
    const sink1 = [];
    await agent["execToolCall"]({ name: "plan", args: { objective: "build sat engine", files: "engine.js: creating", next_step: "implement sat" } }, undefined, sink1);
    planResultText = sink1[0] || "";
    assert(planResultText.includes("task state updated (objective and next step recorded)"), "plan: returns concise confirmation");
    assert(!planResultText.includes("[TASK STATE]"), "plan: does NOT dump raw multi-line anchor into tool result");
  }

  // 6. Strip [TASK STATE] leak from assistant replies
  {
    const leakedGemma = "<|channel>thought\nDone<channel|>Project complete.\n[TASK STATE]\nOBJECTIVE: build sat\nFILES: engine.js\nNEXT STEP: finished";
    assert(!OpenAIProvider.stripGemma(leakedGemma).includes("[TASK STATE]"), "strip: stripGemma removes [TASK STATE] leak");
    assert(OpenAIProvider.stripGemma(leakedGemma) === "Project complete.", "strip: stripGemma preserves clean text");

    const leakedHarmony = "<|channel|>final<|message|>All files created.\n[TASK STATE]\nOBJECTIVE: rest api\nNEXT STEP: done<|end|>";
    assert(!OpenAIProvider.stripHarmony(leakedHarmony).includes("[TASK STATE]"), "strip: stripHarmony removes [TASK STATE] leak");
    assert(OpenAIProvider.stripHarmony(leakedHarmony) === "All files created.", "strip: stripHarmony preserves clean text");
  }

  // 7. Accidental CJK corruption guard
  {
    const ui = mkUi();
    const agent = new Agent({ ...baseCfg }, ui);
    agent["turnUserText"] = "Build a physics engine with gravity and velocity vectors";
    const sink2 = [];
    await agent["execToolCall"](
      { name: "write", args: { path: "index.html", content: "<p>الجا登力</p>" } },
      undefined,
      sink2
    );
    const writeResult = sink2[0] || "";
    assert(writeResult.includes("ERROR: corrupted token detected: found unintended foreign character"), "guard: blocks corrupted CJK token from non-CJK text");
    assert(writeResult.includes("登"), "guard: identifies the exact foreign glyph");
  }

  console.log(fail === 0 ? `\nRADICAL FIXES TESTS: ${pass} PASS / 0 FAIL` : `\nRADICAL FIXES TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("TEST FAILED:", e.stack); process.exit(1); });
