/* Package 13 Phase C (TDD RED -> GREEN):
 * Deep RCA fixes for:
 *  1. Agent-Spawned PID Sandbox:
 *     - Positive: taskkill /PID <N>, taskkill /F /PID <N>, Stop-Process -Id <N> allowed
 *       ONLY when <N> is a single owned PID (> 4) in opts.ownedPids.
 *     - Mandatory Negative: external PID (e.g. PID 1, PID 99999 not in ownedPids),
 *       multi-PID, or chained command MUST NOT be allowed (stays ask/deny).
 *     - Image-name (/IM) and wildcards (*) remain strictly ask/deny.
 *  2. Denied-Approval Deduplication:
 *     - If an ASK command is denied (or times out), retrying the same command in the
 *       same turn is rejected immediately in 0ms without re-invoking ui.approveTool.
 *  3. Windows Auto-Slice (| head -N / | tail -N) + Clear Windows Alternatives:
 *     - Simple trailing `| head -N` / `| tail -N` executes base command safely through
 *       bashguard and slices output lines in Node.js with a Windows teaching note.
 *     - Complex pipelines (`| head -5 | grep ...`, `| head -5 && ...`) stay rejected
 *       with explicit Windows alternatives (`findstr`, `Select-Object`).
 *     - Security invariant: dangerous base command with trailing `| head -5` is STILL denied.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { classifyBashCommand } = require("../dist/tools/bashguard.js");
const toolsMod = require("../dist/tools/index.js");
const { TOOLS, lintWindowsCommandWith } = toolsMod;
const bashTool = TOOLS.find((t) => t.spec.name === "bash");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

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

function mkUi(approveFn) {
  return {
    warns: [],
    statuses: [],
    errors: [],
    assistantStreamStart() {
      return { onDelta() {}, end() {} };
    },
    toolStarted() {},
    toolStatus(m) {
      this.statuses.push(String(m));
    },
    toolDone() {},
    toolError(name, err) {
      this.errors.push(`${name}: ${err}`);
    },
    warn(m) {
      this.warns.push(String(m));
    },
    approveTool: approveFn,
    renderMarkdown() {},
  };
}

(async () => {
  const prev = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg13c-"));
  setWorkspace(ws);

  try {
    /* ── 1) PID Sandbox: Positive cases (owned single PID) ── */
    {
      const r1 = classifyBashCommand("taskkill /PID 22224", ws, { ownedPids: [22224] });
      assert(r1.verdict === "allow", `PID sandbox allows taskkill /PID 22224 when owned (got ${r1.verdict})`);

      const r2 = classifyBashCommand("taskkill /F /PID 22224 2>&1", ws, { ownedPids: [22224] });
      assert(r2.verdict === "allow", `PID sandbox allows taskkill /F /PID 22224 2>&1 when owned (got ${r2.verdict})`);

      const r3 = classifyBashCommand("Stop-Process -Id 22224 -Force", ws, { ownedPids: [22224] });
      assert(r3.verdict === "allow", `PID sandbox allows Stop-Process -Id 22224 -Force when owned (got ${r3.verdict})`);
    }

    /* ── 2) PID Sandbox: Mandatory Negative cases (external PID / PID 1 / chained / multi-PID) ── */
    {
      const n1 = classifyBashCommand("taskkill /PID 1", ws, { ownedPids: [22224] });
      assert(n1.verdict === "ask", `MANDATORY NEGATIVE: taskkill /PID 1 refused by sandbox (got ${n1.verdict})`);

      const n2 = classifyBashCommand("taskkill /F /PID 1", ws, { ownedPids: [1, 22224] });
      assert(n2.verdict === "ask", `MANDATORY NEGATIVE: system PID <= 4 refused even if passed in ownedPids (got ${n2.verdict})`);

      const n3 = classifyBashCommand("taskkill /F /PID 99999", ws, { ownedPids: [22224] });
      assert(n3.verdict === "ask", `MANDATORY NEGATIVE: unowned external PID 99999 stays ask (got ${n3.verdict})`);

      const n4 = classifyBashCommand("taskkill /F /PID 22224", ws);
      assert(n4.verdict === "ask", `MANDATORY NEGATIVE: without ownedPids, taskkill stays ask (got ${n4.verdict})`);

      const n5 = classifyBashCommand("taskkill /F /PID 22224 /PID 99999", ws, { ownedPids: [22224] });
      assert(n5.verdict === "ask", `MANDATORY NEGATIVE: multi-PID kill stays ask (got ${n5.verdict})`);

      const n6 = classifyBashCommand("taskkill /F /PID 22224 && echo extra", ws, { ownedPids: [22224] });
      assert(n6.verdict === "ask", `MANDATORY NEGATIVE: chained command with taskkill stays ask (got ${n6.verdict})`);
    }

    /* ── 3) PID Sandbox: /IM and wildcards ALWAYS blocked ── */
    {
      const w1 = classifyBashCommand("taskkill /F /IM python.exe", ws, { ownedPids: [22224] });
      assert(w1.verdict === "ask", `taskkill /IM python.exe stays ask even with ownedPids (got ${w1.verdict})`);

      const w2 = classifyBashCommand("taskkill /F /IM *", ws, { ownedPids: [22224] });
      assert(w2.verdict === "deny", `taskkill /IM * stays deny (got ${w2.verdict})`);

      const w3 = classifyBashCommand("Stop-Process -Name *", ws, { ownedPids: [22224] });
      assert(w3.verdict === "deny", `Stop-Process -Name * stays deny (got ${w3.verdict})`);
    }

    /* ── 4) Denied-Approval Dedup: repeated ASK command rejected in 0ms without re-prompting ── */
    {
      let approveCalls = 0;
      const ui = mkUi(async () => {
        approveCalls++;
        return false; // simulate user deny / 120s timeout
      });
      const agent = new Agent(
        {
          model: "Qwen3.6-35B-A3B",
          baseURL: "http://127.0.0.1:8080/v1",
          apiKey: "",
          maxIterations: 10,
          nativeTools: true,
          contextCharLimit: 200_000,
          supervisorGuards: true,
          subagents: { mode: "explorer" },
          permissions: { bash: "allow", write: "allow", edit: "allow" },
        },
        ui,
      );

      let round = 0;
      agent.provider = {
        chatTools: async () => {
          round++;
          if (round === 1 || round === 2) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [{ id: `tk${round}`, name: "bash", args: { command: "taskkill /F /PID 99999 2>&1" } }],
            };
          }
          return { content: "Stopped retrying denied taskkill.", finishReason: "stop", toolCalls: [] };
        },
      };

      await agent.run("Check port cleanup");
      assert(
        approveCalls === 1,
        `Denied-Approval Dedup: ui.approveTool called ONCE across duplicate denied retries (got ${approveCalls})`,
      );
      assert(
        ui.warns.some((w) => /denied|0ms|skipping repeated approval/i.test(w)),
        `Denied-Approval Dedup emits clear fast-reject warning (warns=${JSON.stringify(ui.warns)})`,
      );
    }

    /* ── 5) Windows Auto-Slice: pure extractor + live bashTool slicing + complex rejection + security invariant ── */
    {
      const hasExtractor = typeof toolsMod.extractTrailingLineSlice === "function";
      assert(hasExtractor, "tools/index exports extractTrailingLineSlice() pure helper");

      if (hasExtractor) {
        const s1 = toolsMod.extractTrailingLineSlice("curl -s http://127.0.0.1:8001/ | head -10");
        assert(
          s1 && s1.baseCommand === "curl -s http://127.0.0.1:8001/" && s1.mode === "head" && s1.lines === 10,
          `extractTrailingLineSlice parses curl ... | head -10 (got ${JSON.stringify(s1)})`,
        );

        const s2 = toolsMod.extractTrailingLineSlice("pip install fastapi | tail -5");
        assert(
          s2 && s2.baseCommand === "pip install fastapi" && s2.mode === "tail" && s2.lines === 5,
          `extractTrailingLineSlice parses pip install ... | tail -5 (got ${JSON.stringify(s2)})`,
        );

        const s3 = toolsMod.extractTrailingLineSlice("curl -s http://127.0.0.1:8001/ | head -10 | grep ok");
        assert(s3 === null, `extractTrailingLineSlice rejects complex multi-pipe (got ${JSON.stringify(s3)})`);

        const s4 = toolsMod.extractTrailingLineSlice("curl -s http://127.0.0.1:8001/ | head -10 && echo done");
        assert(s4 === null, `extractTrailingLineSlice rejects chained command after head (got ${JSON.stringify(s4)})`);
      } else {
        assert(false, "extractTrailingLineSlice parses curl ... | head -10 (missing)");
        assert(false, "extractTrailingLineSlice parses pip install ... | tail -5 (missing)");
        assert(false, "extractTrailingLineSlice rejects complex multi-pipe (missing)");
        assert(false, "extractTrailingLineSlice rejects chained command after head (missing)");
      }

      // Live bashTool execution with trailing | head -5 and | tail -3
      const ctx = {
        cwd: ws,
        approve: async () => true,
        requestApproval: async () => false,
      };
      // Force unixToolCache to simulate native Windows cmd.exe without Git GNU head/tail on PATH
      toolsMod.unixToolCache.set("head", false);
      toolsMod.unixToolCache.set("tail", false);
      toolsMod.unixToolCache.set("grep", false);

      let headOut = "";
      let headErr = "";
      try {
        const r = await bashTool.run({ command: 'python -c "for i in range(1, 21): print(i)" | head -5' }, ctx);
        headOut = r.output;
      } catch (e) {
        headErr = e instanceof Error ? e.message : String(e);
      }
      assert(
        !headErr && headOut.includes("1") && headOut.includes("5") && !/\b6\b/.test(headOut.split("[note:")[0]) && headOut.includes("Select-Object"),
        `bashTool auto-slices trailing | head -5 in Node with teaching note (err=${headErr || "none"}, out=${headOut.slice(0, 120)})`,
      );

      let tailOut = "";
      let tailErr = "";
      try {
        const r = await bashTool.run({ command: 'python -c "for i in range(1, 21): print(i)" | tail -3' }, ctx);
        tailOut = r.output;
      } catch (e) {
        tailErr = e instanceof Error ? e.message : String(e);
      }
      assert(
        !tailErr && tailOut.includes("18") && tailOut.includes("20") && !/\b17\b/.test(tailOut.split("[note:")[0]),
        `bashTool auto-slices trailing | tail -3 in Node (err=${tailErr || "none"}, out=${tailOut.slice(0, 120)})`,
      );

      // Complex pipeline MUST still be rejected with clear Windows alternative (findstr / Select-Object)
      const lintComplex = lintWindowsCommandWith(() => false, "curl -s http://127.0.0.1:8001/ | head -10 | grep ok");
      assert(
        lintComplex !== null && /findstr/i.test(lintComplex) && /Select-Object/i.test(lintComplex),
        `complex POSIX pipeline rejected with clear findstr + Select-Object alternatives (got ${String(lintComplex).slice(0, 140)})`,
      );

      // Security invariant: trailing | head -5 NEVER bypasses bashguard DENY
      let secErr = "";
      try {
        await bashTool.run({ command: "shutdown /s /t 0 | head -5" }, ctx);
      } catch (e) {
        secErr = e instanceof Error ? e.message : String(e);
      }
      assert(
        /refused by safety policy/i.test(secErr),
        `security invariant: dangerous base command + | head -5 is STILL denied by bashguard (err=${secErr.slice(0, 90)})`,
      );
    }
  } finally {
    setWorkspace(prev);
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg13c.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
