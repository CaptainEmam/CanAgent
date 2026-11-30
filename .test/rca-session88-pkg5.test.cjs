/* Package 5 (Session 88 RCA 2026-11-30) — Honest Task Plan auto-advancement,
 * transparent Evidence Card (stopReason + stale-after-red), SSE contract sync
 * (`reflection-triggered`), and Timeline error-count phase headline signal. */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { Agent } = require("../dist/agent/agent.js");
const { CHAT_SSE_EVENT_TYPES } = require("../dist/server/sse-contract.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");
const { EvidenceTracker } = require("../ui/evidence-card.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const ROOT = path.resolve(__dirname, "..");

function mkUi() {
  return {
    warns: [],
    planUpdates: [],
    assistantStreamStart() { return { onDelta() {}, end() {} }; },
    toolStarted() {},
    toolStatus() {},
    toolDone() {},
    toolError() {},
    warn(m) { this.warns.push(String(m)); },
    taskPlanUpdated(s) { this.planUpdates.push({ ...s }); },
    approveTool: async () => true,
    renderMarkdown() {},
  };
}

(async () => {
  // 1) SSE contract includes reflection-triggered & ui/app.js handles it cleanly
  {
    assert(
      CHAT_SSE_EVENT_TYPES.includes("reflection-triggered"),
      "pkg5: CHAT_SSE_EVENT_TYPES declares 'reflection-triggered'",
    );
    const appJs = fs.readFileSync(path.join(ROOT, "ui", "app.js"), "utf8");
    assert(
      appJs.includes('case "reflection-triggered":'),
      "pkg5: ui/app.js handles 'reflection-triggered' without unhandled-SSE noise",
    );
    let parseOk = true;
    try { new vm.Script(appJs, { filename: "ui/app.js" }); } catch { parseOk = false; }
    assert(parseOk, "pkg5: ui/app.js parses cleanly");
  }

  // 2) Task Plan nextStep auto-advances across file creation, test failure, and stalled teardown
  {
    const prev = getCwd();
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg5-"));
    setWorkspace(ws);
    try {
      const ui = mkUi();
      const g = new Agent(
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
      g.setTaskState({
        objective: "Build QR Code Studio",
        files: "requirements.txt: pending\nqr_studio.py: pending\ntests/test_qr_studio.py: pending",
        nextStep: "Install required libraries and create requirements.txt",
        openIssue: "",
      });

      g.updateTaskFileStatuses([path.join(ws, "requirements.txt")], "created");
      assert(
        g.getTaskState().nextStep === "Create qr_studio.py",
        `pkg5: nextStep advances past requirements.txt → Create qr_studio.py (got: ${g.getTaskState().nextStep})`,
      );

      g.updateTaskFileStatuses([path.join(ws, "qr_studio.py")], "created");
      assert(
        g.getTaskState().nextStep === "Create tests/test_qr_studio.py",
        `pkg5: nextStep advances to next pending file (got: ${g.getTaskState().nextStep})`,
      );

      g.updateTaskFileStatuses([path.join(ws, "tests", "test_qr_studio.py")], "created");
      assert(
        g.getTaskState().nextStep === "Run verification tests",
        `pkg5: nextStep advances to Run verification tests once all files exist (got: ${g.getTaskState().nextStep})`,
      );

      g.markTaskTestFailure(
        ["stdout:\n2 failed, 20 passed in 0.8s\nFAILED tests/test_qr_studio.py::test_a\nexit code: 1 (FAILED)"],
        [{ name: "run_tests", args: { path: "tests/test_qr_studio.py" } }],
      );
      assert(
        g.getTaskState().nextStep.includes("Fix failing tests") && g.getTaskState().nextStep.includes("2 failed"),
        `pkg5: red test run updates nextStep immediately (got: ${g.getTaskState().nextStep})`,
      );

      // Teardown on verification-stalled updates nextStep honestly
      g.turnOutcome = "verification-stalled";
      await g.runTeardown();
      assert(
        g.getTaskState().nextStep.startsWith("Stopped —"),
        `pkg5: verification-stalled teardown updates nextStep honestly (got: ${g.getTaskState().nextStep})`,
      );
    } finally {
      setWorkspace(prev);
      try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
    }
  }

  // 3) EvidenceTracker surfaces stale-after-red AND stopReason without breaking cause length
  {
    const t = new EvidenceTracker("C:\\ws");
    t.feed({ type: "tool-start", id: "w1", name: "write", args: { path: "C:\\ws\\qr_studio.py" } });
    t.feed({ type: "tool-done", id: "w1", seq: 2, meta: { add: 546, del: 0 } });
    t.feed({ type: "tool-start", id: "rt1", name: "run_tests", args: { path: "C:\\ws\\tests\\test_qr_studio.py" } });
    t.feed({ type: "tool-done", id: "rt1", seq: 10, meta: { outputPreview: "stdout:\n2 failed, 20 passed\nexit code: 1 (FAILED)" } });
    t.feed({ type: "tool-start", id: "e1", name: "edit", args: { path: "C:\\ws\\qr_studio.py" } });
    t.feed({ type: "tool-done", id: "e1", seq: 12, meta: { addedLines: 5, removedLines: 2 } });
    t.feed({ type: "warn", msg: "⚠ 12 consecutive all-failing rounds — stopped." });
    t.feed({ type: "done", outcome: "verification-stalled", mode: "build" });

    const snap = t.snapshot();
    assert(snap.kind === "failed" && snap.stale === true, "pkg5: EvidenceTracker detects edit after failed verification as stale");
    assert(
      snap.status.includes("Failed verification") && snap.status.includes("edited since last run"),
      `pkg5: status surfaces stale-after-red clearly (${snap.status})`,
    );
    assert(
      snap.stopReason && snap.stopReason.includes("12 consecutive all-failing rounds"),
      `pkg5: stopReason exposes actual stop warning (${snap.stopReason})`,
    );
    assert(
      typeof snap.cause === "string" && snap.cause.length <= 201,
      `pkg5: cause length remains bounded ≤201 (got ${snap.cause && snap.cause.length})`,
    );
  }

  // 4) Timeline TurnDeck headline surfaces error count on multi-tool terminal phase
  {
    const tlSrc = fs.readFileSync(path.join(ROOT, "ui", "timeline-cards.js"), "utf8");
    let tlParseOk = true;
    try { new vm.Script(tlSrc, { filename: "ui/timeline-cards.js" }); } catch { tlParseOk = false; }
    assert(tlParseOk, "pkg5: ui/timeline-cards.js parses cleanly");

    const mkEl = () => ({
      style: {},
      className: "",
      dataset: {},
      innerHTML: "",
      textContent: "",
      children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      appendChild(c) { this.children.push(c); return c; },
      prepend(c) { this.children.unshift(c); },
      remove() {},
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      setAttribute() {},
    });
    const sandbox = {
      window: { S: { lang: "en", timelineStyle: "rail" } },
      document: { createElement: mkEl, getElementById: () => null, querySelector: () => null },
      S: { lang: "en", timelineStyle: "rail" },
      requestAnimationFrame: (fn) => { fn(); return 1; },
      cancelAnimationFrame() {},
      Date,
      Math,
      Set,
      Map,
      Array,
      Object,
      String,
      Number,
      Boolean,
      RegExp,
      JSON,
      console,
    };
    sandbox.globalThis = sandbox.window;
    vm.runInNewContext(tlSrc, sandbox);
    const CanTimeline = sandbox.window.CanTimeline;
    CanTimeline.reset();
    const deck = CanTimeline.ensureDeck(mkEl(), { live: false });
    deck.cards = [
      { kind: "terminal", status: "done", title: "python -c ..." },
      { kind: "terminal", status: "error", title: "pip install ..." },
    ];
    const meta = deck.summaryMeta();
    assert(
      meta.status === "error" && meta.headline.includes("(1 failed)"),
      `pkg5: collapsed multi-terminal phase headline flags failed tool count (${meta.headline})`,
    );
  }

  console.log(`\nrca-session88-pkg5.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
