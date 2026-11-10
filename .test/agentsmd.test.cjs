/* ROADMAP 1.3 — AGENTS.md project memory: auto-injected into the system
 * prompt (survives compaction by construction), capped, and absent-safe. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setWorkspace, getCwd } = require("../dist/runtime.js");
const { Agent } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkUi = () => ({ assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} });
const cfg = { model: "koboldcpp/gpt-oss-20b-F16", baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 2, nativeTools: false, contextCharLimit: 200_000 };

(async () => {
  const prevCwd = getCwd();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-mem-"));
  setWorkspace(cwd); // the agent reads AGENTS.md from the workspace root

  try {
    // (a) no AGENTS.md → no memory section
    const a1 = new Agent({ ...cfg }, mkUi());
    assert(!a1.history[0].content.includes("auto-injected from the workspace root"), "mem: absent file → no injected memory");

    // (b) file present → injected into the system prompt (both the marker and the content)
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "- pytest is the test runner; always add -q\n- port 8001 belongs to the dev server\n", "utf8");
    const a2 = new Agent({ ...cfg }, mkUi());
    const sys2 = a2.history[0].content;
    assert(sys2.includes("# PROJECT MEMORY"), "mem: section header injected");
    assert(sys2.includes("always add -q") && sys2.includes("port 8001"), "mem: memory CONTENT injected");

    // (c) the memory SURVIVES compaction (system messages are never dropped)
    {
      const g = new Agent({ ...cfg }, mkUi());
      g.serverCtxTokens = 16384;
      const fat = [g.history[0]]; // the REAL system prompt (with the injected memory)
      fat.push({ role: "user", content: "TASK: build it" });
      for (let k = 0; k < 12; k++) fat.push({ role: "tool", content: `<mresult tool="bash">\n${"F".repeat(30000)}\n</mresult>` });
      const out = await g.fitToBudget(fat, g.tokenBudget());
      assert(out.some((m) => m.role === "system" && m.content.includes("always add -q")), "mem: memory survives heavy compaction (system untouched)");
    }

    // (d) runaway file → hard cap with a truncation notice
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "M".repeat(20000), "utf8");
    const a3 = new Agent({ ...cfg }, mkUi());
    const sys3 = a3.history[0].content;
    assert(sys3.includes("truncated — keep AGENTS.md under ~100 lines"), "mem: runaway file capped with a notice");
    const memSection = sys3.split("auto-injected from the workspace root")[1] ?? "";
    assert(memSection.length > 0 && memSection.length < 4800, `mem: capped section ≤4.8k chars (got ${memSection.length})`);

    // (e) empty file → treated as absent (the injection marker must vanish;
    // the prompt's own PROJECT MEMORY discipline section is fine to stay)
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "   \n", "utf8");
    const a4 = new Agent({ ...cfg }, mkUi());
    assert(!a4.history[0].content.includes("auto-injected from the workspace root"), "mem: empty file → no injected section (no noise)");

  } finally {
    setWorkspace(prevCwd); // never leak the temp workspace into other tests
  }

  console.log(fail === 0 ? `\nAGENTS.MD TESTS: ${pass} PASS / 0 FAIL` : `\nAGENTS.MD TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
