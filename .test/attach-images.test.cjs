/* VISION ATTACHMENTS — the wire contract: image-bearing messages serialize
 * as OpenAI vision content arrays, ONLY on the LAST imaged message (older
 * rounds degrade to text so history resends never re-upload megabytes). */
const { OpenAIProvider } = require("../dist/providers/openai.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const cfg = { model: "test-model", baseURL: "http://127.0.0.1:9/v1", apiKey: "" };
const p = new OpenAIProvider(cfg);

(() => {
  const msgs = [
    { role: "system", content: "sys prompt" },
    { role: "user", content: "old turn + image", images: ["data:image/png;base64,OLD"] },
    { role: "assistant", content: "done" },
    { role: "user", content: "new turn + 2 images", images: ["data:image/jpeg;base64,J1", "data:image/png;base64,P2"] },
  ];
  const b = JSON.parse(p.body(msgs, false));
  const w = b.messages;

  assert(w[0].content === "sys prompt" && typeof w[0].content === "string", "system message stays a plain string");
  assert(w[1].content === "old turn + image", "OLDER imaged message degrades to text (no re-upload)");
  assert(Array.isArray(w[3].content), "LAST imaged message becomes a content array");
  assert(w[3].content[0].type === "text" && w[3].content[0].text === "new turn + 2 images", "content[0] carries the text part");
  assert(w[3].content[1].type === "image_url" && w[3].content[1].image_url.url === "data:image/jpeg;base64,J1", "image 1 rides as image_url");
  assert(w[3].content[2].image_url.url === "data:image/png;base64,P2", "image 2 rides as image_url");

  // no images anywhere → everything stays plain strings (zero wire change)
  const b2 = JSON.parse(p.body([{ role: "user", content: "plain" }], false));
  assert(typeof b2.messages[0].content === "string", "imageless history is byte-identical to the old wire");

  // tool continuation messages unaffected
  const b3 = JSON.parse(p.body([
    { role: "user", content: "q" },
    { role: "assistant", content: "", toolCalls: [{ id: "t1", name: "bash", args: { command: "dir" } }] },
    { role: "tool", content: "out", tool_call_id: "t1" },
  ], false));
  assert(b3.messages[2].tool_call_id === "t1" && typeof b3.messages[2].content === "string", "tool continuation wire untouched");

  console.log(`\nattach-images.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
