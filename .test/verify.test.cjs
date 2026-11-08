/* harness: test-mode output truncation (head + tail kept) */
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const ui = {
  assistantStreamStart: () => ({ onDelta() {}, end() {} }),
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warn() {}, approveTool: async () => true, renderMarkdown() {},
};

// plugin isolation: no MCP children / status warns inside this scripted run
const cfg = loadConfig();
cfg.plugins = { enabled: false };
const agent = new Agent(cfg, ui);

// 20000-char output: A0..A9999 head + Z-tail
const mk = (prefix, n) => Array.from({ length: n }, (_, i) => prefix + i).join("\n");
const big = mk("AHEAD-", 3000) + "\n" + mk("MIDFILL-", 3000) + "\n" + mk("ZTAIL-", 3000);

// 1) test mode → head AND tail survive, middle is cut
agent["pushToolResult"]("bash", big, true);
let hist = agent.visibleMessages();
let last = hist[hist.length - 1].content;
assert(last.includes("AHEAD-0"), "test-mode keeps HEAD (first errors)");
assert(last.includes("ZTAIL-2999"), "test-mode keeps TAIL (final summary counts)");
assert(last.includes("chars of the middle cut"), "test-mode explains the middle cut");
assert(last.length < 13000, "test-mode total stays under budget (len=" + last.length + ")");
assert(!last.includes("MIDFILL-2000"), "middle really cut");

// 2) plain mode → T2 smart truncation: head + preserved ERROR lines + tail
// (session 06/11: head-only amputated the decisive error line + exit code)
agent["pushToolResult"]("read", big, false);
hist = agent.visibleMessages();
last = hist[hist.length - 1].content;
assert(last.includes("output truncated — was " + big.length + " chars"), "plain-mode keeps the truncation notice");
assert(last.includes("ZTAIL-2999"), "plain-mode keeps the TAIL (exit code / final summary survive)");
assert(last.includes("AHEAD-0"), "plain-mode keeps the HEAD (context start)");
assert(last.length < 16000, "plain-mode total stays near budget (len=" + last.length + ")");

// 3) small outputs untouched
agent["pushToolResult"]("bash", "tiny", true);
hist = agent.visibleMessages();
assert(hist[hist.length - 1].content.includes("tiny"), "small output passes verbatim");

console.log("done.");
