/* Wave 3 Polish Tests (P1-2, P2-1):
 *  - P1-2a: ReadSpiralGuard treats `plan` as neutral (neither resets nor falsely
 *           increments discovery/grep/post-green streaks when called alone or with reads).
 *  - P1-2b: Duplicate unchanged-region re-reads (same file + same starting line offset)
 *           inject an actionable anti-loop NOTE on the 2nd read, stay silent on distinct
 *           offsets, and reset cleanly after an edit.
 *  - P2-1:  nativeSystemPrompt includes scoped spec-contradiction conflict guidance.
 * Author: CanAgent
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ReadSpiralGuard, DISCOVERY_SPIRAL_FEEDBACK, POST_GREEN_DISCOVERY_FEEDBACK } = require("../dist/agent/guards.js");
const { nativeSystemPrompt } = require("../dist/agent/native_prompt.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
const assert = (cond, msg) => {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
};

function testP12A_PlanNeutrality() {
  const g = new ReadSpiralGuard();
  for (let i = 1; i <= 6; i++) {
    g.observe({ toolNames: ["read"], touchedCode: false, verifiedGreen: false });
  }
  // Standalone `plan` call must NOT reset discoveryCount
  const pv = g.observe({ toolNames: ["plan"], touchedCode: false, verifiedGreen: false });
  assert(pv.inject === null && g.discoveryCount === 6, `P1-2a: standalone plan keeps discoveryCount=6 (got ${g.discoveryCount})`);

  // Mixed `["read", "plan"]` round counts as discovery (does NOT reset!)
  for (let i = 7; i <= 11; i++) {
    g.observe({ toolNames: ["read", "plan"], touchedCode: false, verifiedGreen: false });
  }
  assert(g.discoveryCount === 11, `P1-2b: [read, plan] advances discoveryCount to 11 (got ${g.discoveryCount})`);
  const hit = g.observe({ toolNames: ["grep", "plan"], touchedCode: false, verifiedGreen: false });
  assert(hit.reason === "discovery-spiral" && hit.inject === DISCOVERY_SPIRAL_FEEDBACK, "P1-2c: 12th discovery round with interleaved plan still fires discovery-spiral");

  // Real edit still resets cleanly
  g.observe({ toolNames: ["edit"], touchedCode: true, verifiedGreen: false });
  assert(g.discoveryCount === 0 && g.grepCount === 0, "P1-2d: real edit still resets counters to 0");

  // Post-green read counter survives interleaved `plan` call
  const g2 = new ReadSpiralGuard();
  g2.observe({ toolNames: ["run_tests"], touchedCode: false, verifiedGreen: true });
  for (let i = 1; i <= 5; i++) {
    g2.observe({ toolNames: ["read"], touchedCode: false, verifiedGreen: false });
  }
  g2.observe({ toolNames: ["plan"], touchedCode: false, verifiedGreen: false });
  const pg = g2.observe({ toolNames: ["read"], touchedCode: false, verifiedGreen: false });
  assert(pg.reason === "post-green" && pg.inject === POST_GREEN_DISCOVERY_FEEDBACK, "P1-2e: post-green discovery counter survives interleaved plan call");
}

async function testP12B_DuplicateReadWindowNote() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-w3-win-"));
  try {
    const lines = Array.from({ length: 80 }, (_, i) => `line_${i + 1} = ${i + 1}`).join("\n") + "\n";
    fs.writeFileSync(path.join(ws, "schema.py"), lines, "utf8");
    setWorkspace(ws);

    const ui = {
      assistantStreamStart() { return { onDelta() {}, end() {} }; },
      toolStarted() {},
      toolStatus() {},
      toolDone() {},
      toolError() {},
      warn() {},
      renderMarkdown() {},
      async approveTool() { return true; },
    };
    const cfg = {
      baseURL: "http://127.0.0.1:1/v1",
      apiKey: "test",
      model: "mock-model",
      nativeTools: true,
      maxIterations: 10,
      workspace: ws,
      autoSession: false,
      telemetry: false,
      permissions: { bash: "allow", write: "allow", edit: "allow" },
    };
    const agent = new Agent(cfg, ui);

    let step = 0;
    const seenToolOutputs = [];
    const scripted = [
      // 1) Read offset 10, limit 20 -> clean (1st time)
      { content: "", toolCalls: [{ id: "r1", name: "read", args: { path: "schema.py", offset: 10, limit: 20 } }] },
      // 2) Read DIFFERENT offset 40, limit 10 -> clean (distinct window)
      { content: "", toolCalls: [{ id: "r2", name: "read", args: { path: "schema.py", offset: 40, limit: 10 } }] },
      // 3) Re-read SAME offset 10, limit 10 without editing -> NOTE injected!
      { content: "", toolCalls: [{ id: "r3", name: "read", args: { path: "schema.py", offset: 10, limit: 10 } }] },
      // 4) Edit schema.py -> clears window counter
      { content: "", toolCalls: [{ id: "e1", name: "edit", args: { path: "schema.py", oldString: "line_10 = 10", newString: "line_10 = 100" } }] },
      // 5) Read offset 10 after edit -> clean again!
      { content: "", toolCalls: [{ id: "r4", name: "read", args: { path: "schema.py", offset: 10, limit: 10 } }] },
      { content: "Done.", toolCalls: [] },
    ];
    agent.provider = {
      chatTools: async (msgs) => {
        const lastTool = [...msgs].reverse().find((m) => m.role === "tool");
        if (lastTool) seenToolOutputs.push({ id: lastTool.tool_call_id, content: String(lastTool.content || "") });
        return scripted[Math.min(step++, scripted.length - 1)];
      },
      chatAuto: async () => ({ content: "Done.", toolCalls: [] }),
    };

    await agent.run("Update line_10 in schema.py.");
    const byId = Object.fromEntries(seenToolOutputs.map((x) => [x.id, x.content]));
    assert(!byId.r1.includes("already read"), "P1-2f: first read of offset 10 has no duplicate-window note");
    assert(!byId.r2.includes("already read"), "P1-2g: distinct offset 40 has no duplicate-window note");
    assert(
      byId.r3.includes("already read") && byId.r3.includes("starting at line 10"),
      `P1-2h: overlapping re-read of offset 10 gets duplicate-window NOTE (${byId.r3.slice(-160)})`,
    );
    assert(!byId.r4.includes("already read"), "P1-2i: edit resets duplicate-window counter so fresh post-edit read is clean");
  } finally {
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }
}

function testP21_ScopedSpecContradictionPrompt() {
  const prompt = nativeSystemPrompt("C:\\work", "2026-12-05");
  assert(
    prompt.includes("directly contradicts") && prompt.includes("report the conflict instead of modifying either file"),
    "P2-1: nativeSystemPrompt includes scoped spec-contradiction guidance",
  );
}

(async () => {
  testP12A_PlanNeutrality();
  await testP12B_DuplicateReadWindowNote();
  testP21_ScopedSpecContradictionPrompt();
  console.log(`\nwave3-spiral-and-spec: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("TEST CRASH:", e.stack);
  process.exit(1);
});
