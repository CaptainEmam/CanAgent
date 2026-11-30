/* Package 6 (Session 2 RCA 2026-11-30) — Fail-closed Reviewer Subagent &
 * leaked `<tool_call>` XML sanitization:
 * 1) `isCorruptReviewerOutput` catches raw `<tool_call><function=...>` XML.
 * 2) Synthesis round leaking XML retries once with thinking suppressed; if
 *    still corrupt, returns honest `REVIEW INCOMPLETE` (never raw XML).
 * 3) Agent NEVER calls `onReviewerPass()` on `REVIEW INCOMPLETE` or leaked XML. */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Agent } = require("../dist/agent/agent.js");
const { createReviewerSubagent, isCorruptReviewerOutput } = require("../dist/agent/subagent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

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

const baseCfg = {
  model: "Qwen3.6-35B-A3B",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "",
  maxIterations: 10,
  nativeTools: true,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  subagents: { mode: "sequential" },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

const LEAKED_XML =
  "<tool_call>\n<function=read>\n<parameter=path>qr_studio.py</parameter>\n</function>\n</tool_call>";

(async () => {
  const prev = getCwd();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg6-"));
  setWorkspace(cwd);

  try {
    // 1) Pure corrupt-output classifier
    assert(isCorruptReviewerOutput("") === true, "pkg6: empty string is corrupt");
    assert(isCorruptReviewerOutput(LEAKED_XML) === true, "pkg6: leaked <tool_call><function=read> XML is corrupt");
    assert(isCorruptReviewerOutput("PASS: all checks verified") === false, "pkg6: clean PASS verdict accepted");
    assert(isCorruptReviewerOutput("ISSUES FOUND: qr_studio.py:84 invalid kwarg") === false, "pkg6: clean ISSUES FOUND verdict accepted");

    // 2) Synthesis round leaks XML once → retries with thinking suppressed → recovers clean verdict
    {
      const rev = createReviewerSubagent({ cfg: { ...baseCfg }, focus: "qr_studio.py", cwd, maxRounds: 1 });
      let suppressed = 0;
      let synthCalls = 0;
      rev.provider = {
        suppressThinkingForNextRequest() { suppressed++; },
        chatTools: async (_msgs, tools) => {
          if (tools.length > 0) {
            return { content: "", toolCalls: [{ id: "r1", name: "list", args: { path: "." } }] };
          }
          synthCalls++;
          if (synthCalls === 1) return { content: LEAKED_XML, toolCalls: [] };
          return { content: "ISSUES FOUND: qr_studio.py:84 invalid CTkTabview kwarg", toolCalls: [] };
        },
      };
      const res = await rev.run();
      assert(synthCalls === 2 && suppressed === 1, `pkg6: synthesis retried once with thinking suppressed (synth=${synthCalls}, sup=${suppressed})`);
      assert(res.summary.includes("ISSUES FOUND") && !res.summary.includes("<tool_call>"), `pkg6: recovered clean verdict (${res.summary})`);
    }

    // 3) Synthesis round keeps leaking XML → honest REVIEW INCOMPLETE (NEVER raw XML!)
    {
      const rev = createReviewerSubagent({ cfg: { ...baseCfg }, focus: "qr_studio.py", cwd, maxRounds: 1 });
      rev.provider = {
        suppressThinkingForNextRequest() {},
        chatTools: async (_msgs, tools) => {
          if (tools.length > 0) {
            return { content: "", toolCalls: [{ id: "r1", name: "list", args: { path: "." } }] };
          }
          return { content: LEAKED_XML, toolCalls: [] };
        },
      };
      const res = await rev.run();
      assert(
        res.summary.includes("REVIEW INCOMPLETE") && !res.summary.includes("<tool_call>"),
        `pkg6: persistent leaked XML yields honest REVIEW INCOMPLETE without raw XML (${res.summary})`,
      );
    }

    // 4) Agent fail-closed: REVIEW INCOMPLETE never clears reviewerIssueOpen or calls onReviewerPass()
    {
      const ui = mkUi();
      const agent = new Agent({ ...baseCfg, nativeTools: false }, ui);
      agent.setTaskState({
        objective: "Fix QR Studio",
        files: "qr_studio.py: edited",
        nextStep: "Address Reviewer findings",
        openIssue: "[Reviewer] Issues found — fix and re-verify",
      });
      agent.tools.set("review", {
        spec: { name: "review", description: "r", parameters: {} },
        run: async () => ({ output: "REVIEW INCOMPLETE: Reviewer returned empty output (no verdict produced — do NOT treat as PASS)." }),
      });
      let step = 0;
      const script = [
        '<mtool>{"name":"review","args":{"focus":"qr_studio.py"}}</mtool>',
        "Review was incomplete.",
      ];
      agent.provider = {
        chatAuto: async (_m, onD) => {
          const t = script[Math.min(step++, script.length - 1)];
          onD(t);
          return { content: t, finishReason: "stop" };
        },
      };
      // Seed an open reviewer issue BEFORE the incomplete review call
      agent["verification"].onReviewerIssuesFound();
      await agent.run("re-run review");
      // Note: run() resets verification at turn start; verify directly via openIssue & warn
      assert(
        agent.getTaskState().openIssue.startsWith("[Reviewer]"),
        `pkg6: REVIEW INCOMPLETE did NOT clear existing [Reviewer] openIssue (got: ${agent.getTaskState().openIssue})`,
      );
      assert(
        ui.warns.some((w) => w.includes("REVIEW INCOMPLETE")),
        "pkg6: Agent emitted honest warning when Reviewer returned REVIEW INCOMPLETE",
      );
    }
  } finally {
    setWorkspace(prev);
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nrca-session88-pkg6.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
