/* GLM-4.7-Flash & Universal Multi-Provider Reasoning/Drift Tests:
 *  1. UI modelSupportsReasoning covers all major local & cloud reasoning families
 *  2. Backend TEMPLATE_THINKING_MODEL_RE + Zhipu cloud `thinking:{type:"disabled"}`
 *     + strict cloud exclusion (OpenAI/Google/Anthropic)
 *  3. 400 self-heal strips chat_template_kwargs per endpoint & retries in-flight
 *  4. GLM-4.5/4.7 XML <tool_call><arg_key><arg_value> drift recovery
 *  5. Universal Think-Router handles template-prefilled orphan </think> split across chunks */
const fs = require("node:fs");
const http = require("node:http");
const { OpenAIProvider } = require("../dist/providers/openai.js");
const { extractQwenDrift } = require("../dist/agent/toolparse.js");

let pass = 0, fail = 0;
const assert = (c, m) => { if (c) { pass++; console.log("PASS  " + m); } else { fail++; console.log("FAIL  " + m); } };

// Extract modelSupportsReasoning from ui/app.js so we test the real UI code
const appSrc = fs.readFileSync("ui/app.js", "utf8");
const fnMatch = /function modelSupportsReasoning\(id\) \{[\s\S]*?\n\}/.exec(appSrc);
if (!fnMatch) throw new Error("modelSupportsReasoning not found in ui/app.js");
const modelSupportsReasoning = new Function("id", fnMatch[0].replace(/^function modelSupportsReasoning\(id\) \{/, "").replace(/\}$/, ""));

const mk = (model, reasoning, baseURL) =>
  new OpenAIProvider({ model, baseURL: baseURL || "http://127.0.0.1:8080/v1", apiKey: "", reasoning, requestTimeoutMs: 10000 });

(async () => {
  /* ── 1. UI Reasoning Coverage across Major Providers ── */
  const SHOULD_SUPPORT = [
    "C:\\Users\\Dev\\Downloads\\ABDM\\GLM-4.7-Flash-UD-Q4_K_XL.gguf",
    "glm-4.5-air", "glm-5", "glm-z1-32b",
    "Qwen3.6-35B-A3B-UD-IQ4_XS", "qwq-32b",
    "o1-preview", "o3-mini", "o4-mini", "gpt-5", "gpt-oss-20b",
    "claude-3.7-sonnet", "claude-sonnet-4-20250514", "claude-opus-4",
    "gemini-2.5-pro", "gemini-3-flash", "gemma-4-26b",
    "deepseek-r1", "deepseek-reasoner", "deepseek-v3.2",
    "grok-3-mini", "grok-4", "kimi-k2-thinking", "minimax-m2", "magistral-medium", "nemotron-ultra",
  ];
  for (const m of SHOULD_SUPPORT) {
    assert(modelSupportsReasoning(m) === true, `UI reasoning enabled for: ${m}`);
  }
  const NON_REASONING = ["gpt-4o-mini", "llama-3.1-8b-instruct", "mistral-7b-instruct", "glm-4-9b-chat"];
  for (const m of NON_REASONING) {
    assert(modelSupportsReasoning(m) === false, `UI reasoning stays off for non-reasoning: ${m}`);
  }

  /* ── 2. Backend Off-Switch Matrix (Local + Zhipu Cloud + Strict Clouds) ── */
  {
    const bGlmOff = JSON.parse(mk("GLM-4.7-Flash-UD-Q4_K_XL.gguf", { level: "off" }).body([{ role: "user", content: "hi" }], false));
    assert(bGlmOff.chat_template_kwargs?.enable_thinking === false, "GLM-4.7 local off → chat_template_kwargs.enable_thinking=false");
    assert(bGlmOff.reasoning_effort === undefined, "GLM-4.7 local off → no reasoning_effort");

    const bGlmMed = JSON.parse(mk("GLM-4.7-Flash-UD-Q4_K_XL.gguf", { level: "medium" }).body([{ role: "user", content: "hi" }], false));
    assert(!bGlmMed.chat_template_kwargs, "GLM-4.7 local medium → no chat_template_kwargs");
    assert(bGlmMed.reasoning_effort === "medium", "GLM-4.7 local medium → reasoning_effort=medium");

    const bZhipuCloud = JSON.parse(mk("glm-4.7", { level: "off" }, "https://open.bigmodel.cn/api/paas/v4").body([{ role: "user", content: "hi" }], false));
    assert(bZhipuCloud.thinking?.type === "disabled", "Zhipu official cloud off → thinking:{type:'disabled'}");
    assert(!bZhipuCloud.chat_template_kwargs, "Zhipu official cloud off → no chat_template_kwargs");

    const bOpenAI = JSON.parse(mk("o3-mini", { level: "off" }, "https://api.openai.com/v1").body([{ role: "user", content: "hi" }], false));
    assert(!bOpenAI.chat_template_kwargs, "OpenAI cloud → never sends chat_template_kwargs");

    const bGoogle = JSON.parse(mk("gemini-2.5-pro", { level: "off" }, "https://generativelanguage.googleapis.com/v1beta/openai").body([{ role: "user", content: "hi" }], false));
    assert(!bGoogle.chat_template_kwargs, "Google cloud → never sends chat_template_kwargs");
  }

  /* ── 3. 400 Self-Heal for chat_template_kwargs ── */
  {
    let seen = 0;
    const srv = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        seen++;
        const obj = JSON.parse(raw);
        if (obj.chat_template_kwargs) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Unknown field: chat_template_kwargs" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "ok-healed" }, finish_reason: "stop" }] }));
      });
    });
    const port = await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
    try {
      const p = mk("GLM-4.7-Flash", { level: "off" }, `http://127.0.0.1:${port}/v1`);
      const ch = await p.chat([{ role: "user", content: "test" }]);
      assert(ch.content === "ok-healed", "400 self-heal stripped chat_template_kwargs and retried cleanly");
      assert(seen === 2, `400 self-heal took exactly 2 attempts (got ${seen})`);
      // Subsequent request on same endpoint must omit chat_template_kwargs from the start
      const bNext = JSON.parse(p.body([{ role: "user", content: "next" }], false));
      assert(!bNext.chat_template_kwargs, "subsequent request to healed endpoint omits chat_template_kwargs");
    } finally {
      srv.close();
    }
  }

  /* ── 4. GLM XML <tool_call><arg_key><arg_value> Drift Recovery ── */
  {
    const valid = new Set(["write", "read", "walk", "browser_snapshot"]);
    const glmXml =
      `→ creating file\n<tool_call>write\n` +
      `<arg_key>path</arg_key><arg_value> data/config.json </arg_value>\n` +
      `<arg_key>content</arg_key><arg_value>{"k": 1}</arg_value>\n` +
      `<arg_key>append</arg_key><arg_value>true</arg_value>\n` +
      `</tool_call>`;
    const d1 = extractQwenDrift(glmXml, valid);
    assert(d1.calls.length === 1 && d1.calls[0].name === "write", "GLM XML write drift recovered");
    assert(d1.calls[0].args.path === "data/config.json", "GLM XML path trimmed cleanly");
    assert(d1.calls[0].args.content === '{"k": 1}', "GLM XML JSON file content preserved as exact string");
    assert(d1.calls[0].args.append === true, "GLM XML boolean arg coerced");

    const glmZero = extractQwenDrift(`<tool_call>browser_snapshot</tool_call>`, valid);
    assert(glmZero.calls.length === 1 && glmZero.calls[0].name === "browser_snapshot", "GLM zero-arg tool call recovered");
    const glmUnknown = extractQwenDrift(`<tool_call>made_up_tool</tool_call>`, valid);
    assert(glmUnknown.calls.length === 0, "unknown bare <tool_call> rejected");

    const qwenJson = extractQwenDrift(`<tool_call>{"name":"walk","arguments":{"depth":2}}</tool_call>`, valid);
    assert(qwenJson.calls.length === 1 && qwenJson.calls[0].name === "walk" && qwenJson.calls[0].args.depth === 2, "Qwen JSON drift still works");
  }

  /* ── 5. Orphan </think> Streaming (template-prefilled <think> on GLM-4.7) ── */
  {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunks = ["Thinking about GLM ", "architecture...\n</thi", "nk>\n→ Final reply!"];
      for (const c of chunks) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c }, finish_reason: null }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const port = await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
    try {
      const p = mk("GLM-4.7-Flash", { level: "low" }, `http://127.0.0.1:${port}/v1`);
      let streamedThink = "";
      const ch = await p.chatStream([{ role: "user", content: "hi" }], () => {}, undefined, (t) => (streamedThink += t));
      assert(ch.reasoning === "Thinking about GLM architecture...\n", "orphan </think> routed pre-tag text to reasoning");
      assert(streamedThink === "Thinking about GLM architecture...\n", "orphan </think> emitted reasoning delta");
      assert(ch.content === "\n→ Final reply!", `orphan </think> left clean content (got ${JSON.stringify(ch.content)})`);
    } finally {
      srv.close();
    }
  }

  console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
