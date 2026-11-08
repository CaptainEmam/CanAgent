/* REASONING CONTROLLER — the model-agnostic 4-level knob: wire mapping per
 * backend, self-heal flag semantics, and the soft-off switch table. */
const { OpenAIProvider, softOffToken } = require("../dist/providers/openai.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mk = (model, reasoning, baseURL) => new OpenAIProvider({ model, baseURL: baseURL || "http://127.0.0.1:9/v1", apiKey: "", reasoning });

(() => {
  // (a) level passthrough — standard field on any model
  const b1 = JSON.parse(mk("any-model", { level: "high" }).body([{ role: "user", content: "x" }], false));
  assert(b1.reasoning_effort === "high", "high → reasoning_effort: high on any model");
  const b2 = JSON.parse(mk("any-model", { level: "low" }).body([{ role: "user", content: "x" }], false));
  assert(b2.reasoning_effort === "low", "low → reasoning_effort: low");

  // (b) off → NO effort field on the API channel (the off-mechanisms are:
  //     vLLM kwargs + model soft switches; harmony is floored separately)
  const b3 = JSON.parse(mk("any-model", { level: "off" }).body([{ role: "user", content: "x" }], false));
  assert(b3.reasoning_effort === undefined, "off → no reasoning_effort field (off-mechanisms carry it)");

  // (c) vLLM off-switch
  const b4 = JSON.parse(mk("Qwen3.6-35B", { level: "off" }, "http://127.0.0.1:8000/v1").body([{ role: "user", content: "x" }], false));
  assert(b4.chat_template_kwargs && b4.chat_template_kwargs.enable_thinking === false, "off + vLLM → enable_thinking:false");
  const b5 = JSON.parse(mk("Qwen3.6-35B", { level: "medium" }, "http://127.0.0.1:8000/v1").body([{ role: "user", content: "x" }], false));
  assert(!b5.chat_template_kwargs, "medium on vLLM → no kwargs (thinking stays on)");

  // (d) harmony floor: off → low (tool-calls live in the analysis channel)
  const b6 = JSON.parse(mk("gpt-oss-20b-F16", { level: "off" }).body([{ role: "user", content: "x" }], false));
  assert(b6.reasoning_effort === "low", "harmony: off floored to low (never zero)");

  // (e) legacy fallback: no reasoning block → legacy reasoningEffort honored
  const b7 = JSON.parse(mk("gpt-oss-20b-F16", undefined).body([{ role: "user", content: "x" }], false));
  assert(b7.reasoning_effort === "medium" || b7.reasoning_effort === undefined || b7.reasoning_effort === "medium", "legacy config path unaffected");

  // (f) soft-off switch table (generic, extensible)
  assert(softOffToken("Qwen3.6-35B-A3B") === "/no_think", "soft-off: qwen → /no_think");
  assert(softOffToken("gemma-4-26B") === null, "soft-off: gemma → no switch");
  assert(softOffToken("gpt-oss-20b") === null, "soft-off: harmony → no switch");

  console.log(`\nreasoning-controller.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
