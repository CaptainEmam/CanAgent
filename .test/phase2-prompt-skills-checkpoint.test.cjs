/* Phase 2 — Project-Aware Skill Routing, Streamlined Native Prompt &
 * Contract-Preserving Self-Validating Checkpoint Compaction. */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { Agent } = require("../dist/agent/agent.js");
const { SkillRegistry } = require("../dist/plugins/skills.js");
const { nativeSystemPrompt } = require("../dist/agent/native_prompt.js");
const { SHARED_HARD_RULES_TAIL } = require("../dist/agent/prompt.js");
const { DEFAULTS } = require("../dist/config.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.error("FAIL  " + msg);
  }
}

function mkUi() {
  return {
    warns: [],
    statuses: [],
    errors: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus(m) { this.statuses.push(String(m)); },
    toolDone() {},
    toolError(n, e) { this.errors.push(`${n}: ${e}`); },
    warn(m) { this.warns.push(String(m)); },
    approveTool: async () => true,
    renderMarkdown() {},
    taskPlanUpdated() {},
  };
}

(async () => {
  const ROOT = path.join(__dirname, "..");
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-phase2-"));

  try {
    /* ── 1) Project-aware skill routing ── */
    {
      const r = new SkillRegistry(path.join(ROOT, "skills"), [], null);
      r.refresh(path.join(ROOT, "skills"), [], null);

      const webDir = path.join(ws, "web-app");
      fs.mkdirSync(webDir, { recursive: true });
      fs.writeFileSync(path.join(webDir, "index.html"), "<!doctype html><html><body></body></html>\n", "utf8");

      const emptyWebDir = path.join(ws, "empty-web");
      fs.mkdirSync(emptyWebDir, { recursive: true });

      const pyDir = path.join(ws, "py-app");
      fs.mkdirSync(pyDir, { recursive: true });
      fs.writeFileSync(path.join(pyDir, "pyproject.toml"), "[project]\nname='x'\n", "utf8");

      const webMatch = r.matchForTask("Execute the approved plan step by step and verify with tests.", {
        cwd: webDir,
        contextHint: "Build a complete books library website",
      });
      assert(webMatch === null, `1a: Python testing skill does NOT auto-load in a Web HTML workspace (got ${webMatch?.name ?? "null"})`);

      const emptyWebMatch = r.matchForTask("Execute the approved plan step by step and verify with tests.", {
        cwd: emptyWebDir,
        contextHint: "Build a complete books library website with HTML/CSS/JS",
      });
      assert(emptyWebMatch === null, `1b: Python testing skill does NOT auto-load on an empty workspace whose plan is a website (got ${emptyWebMatch?.name ?? "null"})`);

      const pyMatch = r.matchForTask("Execute the approved plan step by step and verify with tests.", {
        cwd: pyDir,
        contextHint: "Build CLI calculator",
      });
      assert(pyMatch?.name === "testing", `1c: Python testing skill STILL auto-loads in a Python workspace (got ${pyMatch?.name ?? "null"})`);

      const explicitPyMatch = r.matchForTask("Write pytest tests and verify all assertions pass", {
        cwd: emptyWebDir,
        contextHint: "",
      });
      assert(explicitPyMatch?.name === "testing", `1d: explicit pytest mention still loads testing skill even in empty folder`);

      // UI Approve & Build button uses framework-neutral verification wording
      const uiSrc = fs.readFileSync(path.join(ROOT, "ui", "app.js"), "utf8");
      assert(
        uiSrc.includes("Execute the approved plan step by step and verify it works end-to-end.") &&
          !uiSrc.includes("Execute the approved plan step by step and verify with tests."),
        "1e: UI Approve & Build prompt is framework-neutral (no forced 'with tests' Python bias)",
      );
    }

    /* ── 2) Streamlined, contradiction-free nativeSystemPrompt ── */
    {
      const np = nativeSystemPrompt("C:\\proj", "2026-12-07");
      const ownLen = np.length - SHARED_HARD_RULES_TAIL.length;
      // Before Phase 2, native_prompt.ts's own body was ~12.2KB; now trimmed by >50% (< 5,600 chars)
      assert(ownLen < 5600, `2a: nativeSystemPrompt body is streamlined >50% (ownLen=${ownLen} chars, total=${np.length})`);
      assert(
        np.includes("edit({ path, edits: [...] })") &&
          np.includes('process({ action: "start", command, port })') &&
          np.includes("up to 4 edits per turn"),
        "2b: nativeSystemPrompt documents atomic edits[], process tool, and accurate 4-edit batching",
      );
    }

    /* ── 3) Contract-preserving, self-validating Checkpoint Compaction ── */
    {
      const cDir = path.join(ws, "ckpt-web");
      fs.mkdirSync(path.join(cDir, "js"), { recursive: true });
      fs.writeFileSync(
        path.join(cDir, "index.html"),
        '<!doctype html><html><body><input id="search-input"><div id="book-grid"></div></body></html>\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(cDir, "styles.css"),
        '[data-theme="dark"] { --bg: #000; }\n.book-grid { display: grid; }\n',
        "utf8",
      );
      setWorkspace(cDir);

      const agent = new Agent({ ...DEFAULTS, plugins: { enabled: false }, nativeTools: true }, mkUi());
      agent.sessionFiles.set(path.join(cDir, "index.html"), "created");
      agent.sessionFiles.set(path.join(cDir, "styles.css"), "created");

      // Build an over-budget history (> Tier-1 compressed size) so fitToBudget enters Tier-2 <session_checkpoint>
      const fat = "console.log('filler line for compaction test');\n".repeat(160);
      const history = [
        { role: "system", content: "You are CanAgent." },
        { role: "user", content: "Build BookShelf" },
      ];
      for (let k = 1; k <= 8; k++) {
        history.push(
          { role: "assistant", content: `Step ${k} analysis and edits`, toolCalls: [{ id: `c${k}`, name: "bash", args: { command: `echo ${k}` } }] },
          { role: "tool", tool_call_id: `c${k}`, content: fat },
        );
      }
      history.push(
        { role: "assistant", content: "Latest", toolCalls: [{ id: "c9", name: "read", args: { path: "index.html" } }] },
        { role: "tool", tool_call_id: "c9", content: "1: <html></html>" },
      );
      const compacted = await agent.fitToBudget(history, 2200);
      const ckptMsg = compacted.find((m) => m.content && m.content.includes("<session_checkpoint>"));
      assert(
        Boolean(ckptMsg) &&
          ckptMsg.content.includes("WORKSPACE API CONTRACTS") &&
          ckptMsg.content.includes("#search-input") &&
          ckptMsg.content.includes('[data-theme="dark"]'),
        "3a: deterministic <session_checkpoint> preserves live WORKSPACE API CONTRACTS across compaction",
      );

      // Self-validation in buildLedgerNow: reject short stub & degenerate special tokens
      agent.ledgerPending = { sig: 5000, transcript: "some transcript" };
      agent.provider = { chatAuto: async () => ({ content: "ok" }) };
      await agent.buildLedgerNow();
      assert(agent.compactSummary === null, "3b: buildLedgerNow rejects short stub compaction output (<40 chars)");

      agent.ledgerPending = { sig: 5000, transcript: "some transcript" };
      agent.provider = { chatAuto: async () => ({ content: "<|mask_start|> corrupted degenerate output that is longer than forty chars" }) };
      await agent.buildLedgerNow();
      assert(agent.compactSummary === null, "3c: buildLedgerNow rejects degenerate special-token compaction output");

      const validSummary =
        "OBJECTIVE: Build BookShelf web app.\nDONE: Created index.html and styles.css.\nNEXT: Wire search input and verify in browser.";
      agent.ledgerPending = { sig: 5000, transcript: "some transcript" };
      agent.provider = { chatAuto: async () => ({ content: validSummary }) };
      await agent.buildLedgerNow();
      assert(
        agent.compactSummary && agent.compactSummary.text === validSummary,
        "3d: buildLedgerNow accepts valid structured compaction summary",
      );

      // Subsequent fitToBudget wraps LLM ledger in <session_checkpoint> AND attaches live contracts
      const compacted2 = await agent.fitToBudget(history, 2200);
      const ckptMsg2 = compacted2.find((m) => m.content && m.content.includes("<session_checkpoint>") && m.content.includes("OBJECTIVE: Build BookShelf"));
      assert(
        Boolean(ckptMsg2) && ckptMsg2.content.includes("#search-input"),
        "3e: LLM <session_checkpoint> carries both summary and live WORKSPACE API CONTRACTS",
      );
    }
  } finally {
    setWorkspace(prevCwd);
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nphase2-prompt-skills-checkpoint.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
