/* Package 3 (Session 88 RCA 2026-11-30) — KV-cache-safe tail [TASK STATE]
 * anchor, wire-time compression of old oversized `write` payloads, and
 * byte-identical history[0] across mid-turn file creations. */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildRoundBase, compressOldWriteCalls } = require("../dist/agent/round-context.js");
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

(async () => {
  // 1) Tail anchor keeps prefix 0..N-2 100% byte-identical across taskState mutations
  {
    const baseHist = [
      { role: "system", content: "SYS" },
      { role: "user", content: "Build QR Studio" },
      { role: "assistant", content: "Creating file", toolCalls: [{ id: "tc1", name: "read", args: { path: "a.py" } }] },
      { role: "tool", tool_call_id: "tc1", content: "<mresult tool=\"read\">\nprint(1)\n</mresult>" },
    ];
    const identityFit = async (h) => h.slice();
    const out1 = await buildRoundBase({
      history: baseHist,
      emergencyWindow: false,
      turnToolCalls: 1,
      sessionFiles: new Map(),
      taskState: { objective: "Build QR", files: "a.py: pending", nextStep: "Step 1", openIssue: "" },
      anchor: "[TASK STATE]\nFILES: a.py: pending\nNEXT STEP: Step 1",
      tokenBudget: 50000,
      fitToBudget: identityFit,
    });
    const out2 = await buildRoundBase({
      history: baseHist,
      emergencyWindow: false,
      turnToolCalls: 2,
      sessionFiles: new Map(),
      taskState: { objective: "Build QR", files: "a.py: created", nextStep: "Step 2", openIssue: "Tests failed" },
      anchor: "[TASK STATE]\nFILES: a.py: created\nNEXT STEP: Step 2\nOPEN ISSUE: Tests failed",
      tokenBudget: 50000,
      fitToBudget: identityFit,
    });

    assert(out1.length === baseHist.length, "pkg3: tail anchor adds zero extra role:'user' messages");
    assert(
      JSON.stringify(out1.slice(0, -1)) === JSON.stringify(out2.slice(0, -1)),
      "pkg3: prefix 0..N-2 stays 100% byte-identical when taskState changes (KV-cache preserved)",
    );
    assert(
      out2[out2.length - 1].role === "tool" && out2[out2.length - 1].content.includes("NEXT STEP: Step 2"),
      "pkg3: latest [TASK STATE] rides on the tail tool message (no tool→user role violation)",
    );
    assert(
      !baseHist[baseHist.length - 1].content.includes("[TASK STATE]"),
      "pkg3: original history array is NEVER mutated by tail anchor",
    );
  }

  // 2) compressOldWriteCalls compresses older landed >2KB writes while preserving
  //    the latest write verbatim and never compressing failed writes or mutating history
  {
    const bigBody = "x = 1\n".repeat(600); // 3600 chars
    const hist = [
      { role: "system", content: "SYS" },
      { role: "user", content: "Build app" },
      { role: "assistant", content: "Writing app.py", toolCalls: [{ id: "w1", name: "write", args: { path: "app.py", content: bigBody } }] },
      { role: "tool", tool_call_id: "w1", content: "<mresult tool=\"write\">\nCreated app.py (600 lines)\n</mresult>" },
      { role: "assistant", content: "Failed write", toolCalls: [{ id: "w_fail", name: "write", args: { path: "bad.py", content: bigBody } }] },
      { role: "tool", tool_call_id: "w_fail", content: "<mresult tool=\"write\">\nERROR: permission denied\n</mresult>" },
      { role: "assistant", content: "Latest write", toolCalls: [{ id: "w2", name: "write", args: { path: "latest.py", content: bigBody } }] },
      { role: "tool", tool_call_id: "w2", content: "<mresult tool=\"write\">\nCreated latest.py (600 lines)\n</mresult>" },
    ];
    const projected = compressOldWriteCalls(hist);
    const oldWriteContent = projected[2].toolCalls[0].args.content;
    const failedWriteContent = projected[4].toolCalls[0].args.content;
    const latestWriteContent = projected[6].toolCalls[0].args.content;

    assert(
      oldWriteContent.length < 200 && oldWriteContent.includes("omitted from older turn"),
      `pkg3: older landed >2KB write compressed cleanly (len=${oldWriteContent.length})`,
    );
    assert(failedWriteContent === bigBody, "pkg3: failed write is NOT compressed");
    assert(latestWriteContent === bigBody, "pkg3: latest write round stays verbatim for immediate self-review");
    assert(hist[2].toolCalls[0].args.content === bigBody, "pkg3: original history write payload untouched (non-mutating)");
  }

  // 3) End-to-end Agent turn: mid-turn file creation keeps system prompt history[0] byte-identical
  {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg3-"));
    setWorkspace(cwd);
    const ui = mkUi();
    const agent = new Agent(
      {
        model: "Qwen3.6-35B-A3B",
        baseURL: "http://127.0.0.1:8080/v1",
        apiKey: "",
        maxIterations: 10,
        nativeTools: true,
        contextCharLimit: 200_000,
        permissions: { bash: "allow", write: "allow", edit: "allow" },
      },
      ui,
    );
    const seenSys = [];
    let round = 0;
    const bigSrc = "# line\n".repeat(500);
    agent.provider = {
      chatTools: async (msgs) => {
        round++;
        seenSys.push(msgs[0].content);
        if (round === 1) {
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [
              { id: "p1", name: "plan", args: { objective: "Write app", files: "app.py: pending", next_step: "Write app.py" } },
              { id: "w1", name: "write", args: { path: path.join(cwd, "app.py"), content: bigSrc } },
            ],
          };
        }
        if (round === 2) {
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [{ id: "b1", name: "bash", args: { command: "python -m py_compile app.py" } }],
          };
        }
        // Round 3: under healthy context headroom (<65% budget), round 1 write stays verbatim
        // (preserving KV-cache prefix & cross-file visibility); wire compression engages above 65%.
        const writeMsg = msgs.find((m) => m.role === "assistant" && m.toolCalls?.some((t) => t.name === "write"));
        const keptVerbatimUnderBudget = writeMsg && writeMsg.toolCalls.find((t) => t.name === "write").args.content === bigSrc;
        assert(Boolean(keptVerbatimUnderBudget), "pkg3 e2e: round 1 write stays verbatim under 65% budget (KV-cache & cross-file fidelity)");
        return { content: "Compiled cleanly.", finishReason: "stop", toolCalls: [] };
      },
    };
    await agent.run("Create app.py and compile check it");
    assert(
      seenSys.length >= 3 && seenSys[0] === seenSys[1] && seenSys[1] === seenSys[2],
      "pkg3 e2e: system prompt history[0] stays byte-identical across mid-turn file creations",
    );
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nrca-session88-pkg3.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
