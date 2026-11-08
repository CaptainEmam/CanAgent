/* GEMMA SUBSYSTEM TESTS — verifies dedicated Gemma decoder (src/gemma.ts),
 * Gemma native prompt (src/agent/gemma_prompt.ts), OpenAIProvider.stripGemma,
 * native wire mode for Gemma 4, thought-channel folding, tool-call recovery,
 * and full supervisor guard parity (batching law, verification gate, advisory
 * redirect) while keeping Harmony (gpt-oss) cleanly separated. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { decodeGemmaText, isGemmaModel, parseGemmaArgsObject, extractGemmaToolCalls } = require("../dist/gemma.js");
const { gemmaSystemPrompt, GEMMA_THOUGHT_TAIL } = require("../dist/agent/gemma_prompt.js");
const { OpenAIProvider } = require("../dist/providers/openai.js");
const { Agent, extractGemmaTel } = require("../dist/agent/agent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const mkUi = () => ({
  streams: [],
  rounds: [],
  thoughts: [],
  warns: [],
  started: [],
  done: [],
  errors: [],
  assistantStreamStart() {
    const s = { buf: "", onDelta(d) { this.buf += d; }, end() {} };
    this.streams.push(s);
    return s;
  },
  roundStart() {},
  thinkingDelta(d) { this.thoughts.push(d); },
  assistantRound(text, thinking) { this.rounds.push({ text, thinking }); },
  toolStarted(name, args) { this.started.push({ name, args }); },
  toolStatus() {},
  toolDone(name, args, truncated, meta) { this.done.push({ name, args, meta }); },
  toolError(name, err) { this.errors.push({ name, err }); },
  warn(m) { this.warns.push(m); },
  approveTool: async () => true,
  renderMarkdown() {},
});

const BASE_GEMMA_CFG = {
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
  // (1) Model detection: Gemma 4 / modern Gemma detected; legacy gemma-2 excluded
  assert(isGemmaModel("C:\\Users\\Dev\\Downloads\\ABDM\\gemma-4-26B-A4B-it-abliterated.Q4_K_M.gguf") === true, "gemma: GGUF path gemma-4-26B detected");
  assert(isGemmaModel("google/gemma-4-27b-it") === true, "gemma: google/gemma-4-27b-it detected");
  assert(isGemmaModel("gemma-3-12b-it") === true, "gemma: gemma-3-12b-it detected");
  assert(isGemmaModel("google/gemma-2-9b-it") === false, "gemma: legacy gemma-2-9b-it stays on classic path");
  assert(isGemmaModel("koboldcpp/gpt-oss-20b-F16") === false, "gemma: gpt-oss is not gemma");

  // (2) Gemma <|"|> argument parser
  {
    const obj = parseGemmaArgsObject('{path:<|"|>src/engine.py<|"|>,content:<|"|>import numpy as np\nx = 1<|"|>}');
    assert(obj && obj.path === "src/engine.py" && obj.content === "import numpy as np\nx = 1", "gemma: <|'|> delimited args parsed to valid object");
  }

  // (3) decodeGemmaText: canonical thought + tool_call + final text
  {
    const raw = '<|channel>thought\nWe need to inspect src/engine.py first.<channel|><|tool_call>call:read{path:<|"|>src/engine.py<|"|>}<tool_call|>';
    const d = decodeGemmaText(raw);
    assert(d.hasGemma && d.thoughtText === "We need to inspect src/engine.py first.", "gemma: thought channel lifted");
    assert(d.toolCalls.length === 1 && d.toolCalls[0].name === "read" && d.toolCalls[0].args.path === "src/engine.py", "gemma: tool_call lifted with parsed args");
    assert(d.finalText === "" && d.hasLeak === true, "gemma: thought+tool_call only has empty finalText");
    assert(OpenAIProvider.stripGemma(raw) === "", "gemma: stripGemma drops pure thought+tool_call leak");
  }

  // (4) decodeGemmaText: final answer with thought prefix + stray html/turn tags
  {
    const raw = "<|turn>model\n<|channel>thought\nDone verifying.<channel|>تم إنشاء المشروع واختباره بنجاح.</html><turn|>";
    const d = decodeGemmaText(raw);
    assert(d.thoughtText === "Done verifying.", "gemma: thought separated from final answer");
    assert(d.finalText === "تم إنشاء المشروع واختباره بنجاح.", "gemma: clean Arabic finalText extracted (no </html> or <turn|>)");
    assert(OpenAIProvider.stripGemma(raw) === "تم إنشاء المشروع واختباره بنجاح.", "gemma: stripGemma returns clean final reply");
  }

  // (5) extractGemmaTel: foreign tool alias + heredoc lift
  {
    const valid = new Set(["read", "write", "edit", "list", "glob", "grep", "walk", "bash", "plan", "explore", "pyrun"]);
    const calls = extractGemmaTel('<|tool_call>call:functions.search{query:<|"|>def train<|"|>,path:<|"|>src<|"|>}<tool_call|>', valid);
    assert(calls.length === 1 && calls[0].name === "grep", "gemma: functions.search aliased to grep");
  }

  // (6) Agent wire mode & dedicated prompt for Gemma 4 vs Harmony
  {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-gemma-"));
    setWorkspace(cwd);
    const uiG = mkUi();
    const agentG = new Agent({ ...BASE_GEMMA_CFG }, uiG);
    assert(agentG.nativeTools === true, "gemma: Agent auto-enables nativeTools for gemma-4-26B");
    assert(agentG.gemmaModel === true && agentG.harmonyModel === false, "gemma: gemmaModel=true and harmonyModel=false (clean separation)");
    assert(agentG.history[0].content.includes("# THOUGHT & ROUND DISCIPLINE") && agentG.history[0].content.endsWith("<|think|>"), "gemma: uses dedicated gemmaSystemPrompt with <|think|> tail");
    assert(!agentG.history[0].content.includes("[PLAN] state:"), "gemma: does NOT inject Harmony text scratchpad into Gemma prompt");

    // Step-by-step native tool execution + live thinking + batching law on Gemma
    let round = 0;
    agentG.provider = {
      chatToolsStream: async (_msgs, _tools, onDelta, onThinkingDelta) => {
        round++;
        if (round === 1) {
          onThinkingDelta("Planning the files and writing a.txt, b.txt, and c.txt.");
          onDelta("Stray narration on a tool round that should fold/clear.");
          return {
            content: "Stray narration on a tool round that should fold/clear.",
            reasoning: "Planning the files and writing a.txt, b.txt, and c.txt.",
            finishReason: "tool_calls",
            toolCalls: [
              { id: "c1", name: "plan", args: { objective: "create files", files: "a.txt, b.txt, c.txt", next_step: "write files", open_issue: "" } },
              { id: "c2", name: "write", args: { path: "a.txt", content: "one\n" } },
              { id: "c3", name: "write", args: { path: "b.txt", content: "two\n" } },
              { id: "c4", name: "write", args: { path: "c.txt", content: "three\n" } },
            ],
          };
        }
        if (round === 2) {
          onThinkingDelta("Writing the deferred c.txt file.");
          return {
            content: "",
            reasoning: "Writing the deferred c.txt file.",
            finishReason: "tool_calls",
            toolCalls: [
              { id: "c5", name: "write", args: { path: "c.txt", content: "three\n" } },
            ],
          };
        }
        onThinkingDelta("All files written.");
        onDelta("تم إنشاء جميع الملفات بنجاح.");
        return {
          content: "تم إنشاء جميع الملفات بنجاح.",
          reasoning: "All files written.",
          finishReason: "stop",
        };
      },
    };
    await agentG.run("انشئ الملفات النصية");
    assert(fs.existsSync(path.join(cwd, "a.txt")) && fs.existsSync(path.join(cwd, "b.txt")) && fs.existsSync(path.join(cwd, "c.txt")), "gemma: all 3 files written across 2 batched rounds");
    assert(uiG.warns.some((w) => w.includes("batching law: 2 file writes/edits max per round")), "gemma: batching law enforced (3rd write deferred in round 1)");
    assert(uiG.rounds[0].text === "" && uiG.rounds[0].thinking.includes("Planning the files"), "gemma: tool-round stray prose suppressed while thought row preserved");
    assert(uiG.rounds[2].text === "تم إنشاء جميع الملفات بنجاح.", "gemma: final tool-free summary rendered cleanly");

    setWorkspace(process.cwd());
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* ignore Windows git lock */ }
  }

  /* ── 6. Tool schema optional params & bash timeout floor (19:33 RCA) ── */
  {
    const agent = new Agent({ ...BASE_GEMMA_CFG }, mkUi());
    const schemas = agent.toolSchemas();
    const bashSchema = schemas.find((s) => s.function.name === "bash");
    const editSchema = schemas.find((s) => s.function.name === "edit");
    assert(
      bashSchema &&
        Array.isArray(bashSchema.function.parameters.required) &&
        bashSchema.function.parameters.required.includes("command") &&
        !bashSchema.function.parameters.required.includes("timeout"),
      "schema: bash requires 'command' only (optional 'timeout' not forced)",
    );
    assert(
      editSchema &&
        !editSchema.function.parameters.required.includes("replaceAll"),
      "schema: edit does not force optional 'replaceAll'",
    );

    const { TOOLS } = require("../dist/tools/index.js");
    const bashTool = TOOLS.find((t) => t.spec.name === "bash");
    const res = await bashTool.run(
      { command: "python --version", timeout: 10 },
      { cwd: process.cwd(), approve: async () => true, status: () => {} },
    );
    assert(
      res.output.includes("exit code: 0 (success)") && !res.output.includes("SIGTERM"),
      "bash: timeout:10 (seconds) does not kill python --version at 10ms with SIGTERM",
    );
  }

  /* ── 7. Radical RCA Fixes (gpt-oss & gemma-4 parity) ───────────────── */
  {
    const { hasStreamRepetitionLoop } = require("../dist/providers/openai.js");
    // (a) Stream repetition loop detector catches sentence loops and ..??.. stutters
    const repeatedSentence = "Also we used get_session in tasks router but not imported. ".repeat(6);
    assert(hasStreamRepetitionLoop(repeatedSentence), "stream-breaker: detects 6× consecutive sentence repetition in thinking");
    const garbageStutter = "We need to write tasks router" + "..??".repeat(35);
    assert(hasStreamRepetitionLoop(garbageStutter), "stream-breaker: detects ..??.. degenerate token stutter");
    const normalThinking = "First we create database.py with SQLAlchemy AsyncEngine. Next we define User, Project, and Task models in models.py and wire the FastAPI routers.";
    assert(!hasStreamRepetitionLoop(normalThinking), "stream-breaker: normal reasoning passes untouched");

    // (b) Smart churn breaker: 3 clean multi-chunk authoring steps (write + edit + edit) do NOT trigger false CHURN_PAUSE
    const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-rca-"));
    setWorkspace(cwd2);
    const ui2 = mkUi();
    const agent2 = new Agent({ ...BASE_GEMMA_CFG, model: "gpt-oss-20b-F16" }, ui2);
    let r2 = 0;
    agent2.provider = {
      chatToolsStream: async (_msgs, _tools, _onDelta, onThinking) => {
        r2++;
        onThinking(`Step ${r2}`);
        if (r2 === 1) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "p1", name: "plan", args: { objective: "Build FastAPI tracker", files: "tasks.py: writing", next_step: "write tasks.py" } }, { id: "w1", name: "write", args: { path: "tasks.py", content: "x = 1\n" } }] };
        if (r2 === 2) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "e1", name: "edit", args: { path: "tasks.py", oldString: "x = 1\n", newString: "x = 1\ny = 2\n" } }] };
        if (r2 === 3) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "e2", name: "edit", args: { path: "tasks.py", oldString: "y = 2\n", newString: "y = 2\nz = 3\n" } }] };
        return { content: "Done building tasks.py.", finishReason: "stop" };
      },
    };
    await agent2.run("Build FastAPI project with tasks router");
    const h2 = agent2.visibleMessages();
    assert(!h2.some((m) => m.content.includes("PAUSE: your last 3 write/edit rounds")), "churn: 3 clean authoring steps (write+edit+edit) do NOT trigger false CHURN_PAUSE");
    assert(fs.readFileSync(path.join(cwd2, "tasks.py"), "utf8").includes("z = 3"), "churn: all 3 authoring chunks landed cleanly");

    // (c) Primary objective protection + session files in [TASK STATE]
    agent2.setTaskState({ objective: "Fix XOR training failure", files: "src/network.py: edited", nextStep: "adjust epochs" });
    const anchor2 = agent2.taskStateAnchor();
    assert(anchor2.includes("PRIMARY USER OBJECTIVE") && anchor2.includes("Build FastAPI project"), "taskstate: primary user objective preserved even when plan tool overwrites objective with a sub-bug");
    assert(anchor2.includes("SESSION FILES ON DISK") && anchor2.includes("tasks.py (created)"), "taskstate: session files ledger automatically included in anchor");
    assert(!anchor2.includes("trust it over older context"), "taskstate: toxic 'trust it over older context' instruction removed");

    // (d) Corrupted ..??.. payload blocked before touching disk
    let r3 = 0;
    agent2.provider = {
      chatToolsStream: async () => {
        r3++;
        if (r3 === 1) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "bad1", name: "write", args: { path: "tasks.py", content: "import os\n" + "..??".repeat(20) } }] };
        return { content: "Stopped.", finishReason: "stop" };
      },
    };
    await agent2.run("continue");
    assert(fs.readFileSync(path.join(cwd2, "tasks.py"), "utf8").includes("z = 3"), "corruption-guard: corrupted ..??.. write blocked before overwriting disk file");

    setWorkspace(process.cwd());
    try { fs.rmSync(cwd2, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log(fail === 0 ? `\nGEMMA TESTS: ${pass} PASS / 0 FAIL` : `\nGEMMA TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });

