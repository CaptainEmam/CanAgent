/**
 * Mock OpenAI-compatible server for end-to-end testing of the agent loop.
 * Script: turn 1 → requests a "list" tool call; turn 2 → reads tool result,
 * asks for a "bash" tool call; turn 3 → final answer.
 */
const http = require("node:http");

let turn = 0;

const scripted = [
  // turn 1: call the list tool
  `<mtool>
{"name":"list","args":{"path":"."}}
</mtool>`,
  // turn 2: call bash (writes a marker file to prove cwd resolution)
  `<mtool>
{"name":"bash","args":{"command":"echo probe> marker.txt"}}
</mtool>`,
  // turn 3: final answer
  `Done! I explored the project with **list**, and it works. 🎉`,
];

function sse(res, text) {
  // stream token-by-token to exercise the streaming parser
  const chunks = text.match(/.{1,12}/gs) ?? [];
  let i = 0;
  const timer = setInterval(() => {
    if (i >= chunks.length) {
      res.write(`data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n`);
      res.write(`data: [DONE]\n\n`);
      res.end();
      clearInterval(timer);
      return;
    }
    const payload = { choices: [{ delta: { content: chunks[i] }, finish_reason: null }] };
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
    i++;
  }, 15);
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    console.log(`[mock] ${req.method} ${req.url}`);
    if (req.url.includes("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-model-1" }] }));
      return;
    }
    if (req.url.includes("/chat/completions")) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const text = scripted[turn] ?? "done";
      console.log(`[mock] serving scripted turn ${turn}`);
      turn++;
      sse(res, text);
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
});

server.listen(4321, () => console.log("[mock] listening on http://localhost:4321/v1"));
