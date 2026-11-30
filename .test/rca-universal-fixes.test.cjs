/* Universal RCA Fixes Regression Suite (2026-11-30):
 * Pins all 5 root-cause, model-agnostic fixes from Live Session 2:
 *  1) Fail-closed Reviewer subagent: empty thinking-exhausted reply retries once
 *     with suppressThinkingForNextRequest(); if still empty, returns honest
 *     REVIEW INCOMPLETE (NEVER fabricates "PASS — no issues reported").
 *  2) Continuation nudge & Default-Action in active Build sessions:
 *     - Empty-round [continuation nudge] quotes the active user request so no
 *       model confuses a new follow-up with a completed prior turn.
 *     - Zero-tool summary (even >400 chars, e.g. 650 chars) in a session with
 *       taskState !== null triggers Narration Guard; if still 0 tools, ends
 *       turnOutcome === "unverified" (GoalAnchor puts it in unfinished, NEVER
 *       completed).
 *     - Pure greetings/acks ("thanks!", "شكراً جزيلاً") and direct questions
 *       ("how does main.py work?", "اشرح الواجهة") stay completed with 0 nudges.
 *  3) Bounded post-observation FILE LOCKED unlock:
 *     - After green tests lock a file, live UI/DOM observation (computer_tree /
 *       browser_snapshot / etc.) grants AT MOST 1 bounded unlock per turn.
 *     - After re-verification, a 2nd unprovoked rewrite is still BLOCKED by
 *       FILE LOCKED (phantom-polish protection V18-V21 intact).
 *  4) No false ANALYSIS PARALYSIS on guard-blocked/truncated tool attempts:
 *     - 4+ rounds of __truncated or FILE LOCKED calls NEVER trigger
 *       "ANALYSIS PARALYSIS: ... ZERO tool execution".
 *  5) Timeline restored 0.0s omission across all 4 styles (rail/stack/bento/story):
 *     - Non-live TurnDeck with elapsedMs < 100 omits synthetic 0.0s; live or
 *       real durations (>= 100ms) display normally.
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { Agent } = require("../dist/agent/agent.js");
const { createReviewerSubagent } = require("../dist/agent/subagent.js");
const { setWorkspace } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const mkUi = () => ({
  assistantStreamStart() { return { onDelta() {}, end() {} }; },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [], warn(m) { this.warns.push(m); },
  approveTool: async () => true, renderMarkdown() {},
});

const baseCfg = {
  model: "local/qwen3.6",
  baseURL: "http://127.0.0.1:9999",
  apiKey: "",
  maxIterations: 15,
  nativeTools: false,
  contextCharLimit: 200_000,
  supervisorGuards: true,
  goalAnchorV2: true,
  subagents: { mode: "explorer" },
  permissions: { bash: "allow", write: "allow", edit: "allow", computer: "allow", browser: "allow" },
};

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-rca-univ-"));
  setWorkspace(cwd);

  // ── 1a) Fail-closed Reviewer: empty round 1 → suppresses thinking + retries → returns real verdict
  {
    const rev = createReviewerSubagent({
      cfg: { ...baseCfg, nativeTools: true },
      focus: "review app.py",
      cwd,
      maxRounds: 4,
    });
    let calls = 0;
    let suppressed = 0;
    rev.provider = {
      suppressThinkingForNextRequest() { suppressed++; },
      chatTools: async () => {
        calls++;
        if (calls === 1) return { content: "", finishReason: "length", toolCalls: [] };
        return { content: "ISSUES FOUND: app.py:12 missing import", finishReason: "stop", toolCalls: [] };
      },
    };
    const r = await rev.run();
    assert(suppressed === 1, `rca-1a: empty reviewer round suppressed thinking before retry (got ${suppressed})`);
    assert(calls === 2, `rca-1a: reviewer retried once after empty reply (got ${calls})`);
    assert(r.summary.includes("ISSUES FOUND: app.py:12"), `rca-1a: retry verdict preserved (${r.summary})`);
  }

  // ── 1b) Fail-closed Reviewer: empty round 1 AND empty retry → honest REVIEW INCOMPLETE (NEVER PASS!)
  {
    const rev = createReviewerSubagent({
      cfg: { ...baseCfg, nativeTools: false },
      focus: "review app.py",
      cwd,
      maxRounds: 4,
    });
    let calls = 0;
    let suppressed = 0;
    rev.provider = {
      suppressThinkingForNextRequest() { suppressed++; },
      chatAuto: async () => {
        calls++;
        return { content: "   ", finishReason: "length" };
      },
    };
    const r = await rev.run();
    assert(suppressed === 1 && calls === 2, `rca-1b: reviewer attempted 1 retry with thinking suppressed (suppressed=${suppressed}, calls=${calls})`);
    assert(r.summary.includes("REVIEW INCOMPLETE"), `rca-1b: returns honest REVIEW INCOMPLETE (${r.summary})`);
    assert(!/^\s*PASS\b/i.test(r.summary), `rca-1b: NEVER fabricates PASS on empty output`);
  }

  // ── 2a) Continuation nudge quotes active user request (no cross-turn confusion)
  {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg, nativeTools: true }, ui);
    g.taskState = { objective: "Build QR Studio", files: "app.py: done", nextStep: "", openIssue: "" };
    let seenNudge = "";
    let calls = 0;
    g.provider = {
      chatTools: async (msgs) => {
        calls++;
        if (calls === 1) return { content: "", finishReason: "stop", toolCalls: [] };
        const nudgeMsg = [...msgs].reverse().find((m) => m.role === "user" && m.content.includes("[continuation nudge]"));
        seenNudge = nudgeMsg ? nudgeMsg.content : "";
        return {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [{ id: "r1", name: "read", args: { path: "app.py" } }],
        };
      },
    };
    fs.writeFileSync(path.join(cwd, "app.py"), "print('hi')\n", "utf8");
    // On round 3 stop cleanly
    const origChatTools = g.provider.chatTools;
    g.provider.chatTools = async (msgs) => {
      if (calls >= 2) return { content: "Inspected app.py.", finishReason: "stop", toolCalls: [] };
      return origChatTools(msgs);
    };
    await g.run("the GUI not organized please develope it to be proffesional");
    assert(seenNudge.includes("[continuation nudge]"), "rca-2a: continuation nudge fired on empty round");
    assert(seenNudge.includes("the GUI not organized please develope it to be proffesional"), "rca-2a: continuation nudge quotes the active user request");
    assert(seenNudge.includes("do NOT assume a prior completed turn satisfies it"), "rca-2a: continuation nudge explicitly blocks prior-turn confusion");
  }

  // ── 2b) Active Build session (taskState !== null): zero-tool long summary (>400 chars) nudged & marked unverified
  {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg }, ui);
    g.taskState = { objective: "Build QR Studio", files: "app.py: done", nextStep: "", openIssue: "" };
    const longFakeDone1 =
      "The task is fully complete. All files exist, all 13 tests pass, and the independent review passed with no issues. " +
      "Files Created: requirements.txt, qr_studio/__init__.py, qr_studio/main.py, tests/test_qr_studio.py. " +
      "Verification: 13/13 tests passed | Review: PASS. The app features a professional dark-mode UI with two organized tabs: " +
      "Generate QR (input field, color presets, logo overlay, live preview canvas, Save PNG) and Scan QR (load image, OpenCV decoding, copy to clipboard). " +
      "Everything is ready and polished for production use without any further edits needed.";
    const longFakeDone2 = longFakeDone1 + " Confirmed again.";
    const longFakeDone3 = longFakeDone1 + " Final confirmation.";
    let i = 0;
    const replies = [longFakeDone1, longFakeDone2, longFakeDone3];
    g.provider = {
      chatAuto: async (_m, onD) => {
        const t = replies[Math.min(i++, replies.length - 1)];
        onD(t);
        return { content: t, finishReason: "stop" };
      },
    };
    await g.run("the GUI not organized please develope it to be proffesional");
    const nudged = ui.warns.some((w) => w.includes("narration without action"));
    assert(longFakeDone1.length > 400 && longFakeDone1.length < 1200, `rca-2b: test summary is >400 chars (${longFakeDone1.length})`);
    assert(nudged, "rca-2b: active Build session nudged >400-char zero-tool summary despite typos/phrasing");
    assert(g.turnOutcome === "unverified", `rca-2b: zero-tool active follow-up ended unverified (got ${g.turnOutcome})`);
    // Trigger archival into GoalAnchor on next turn
    await g.run("explain how the app works?");
    const ga = g.getGoalAnchorState();
    assert(ga.completed.length === 0 && ga.unfinished.length === 1, `rca-2b: GoalAnchor puts zero-tool unverified follow-up in unfinished, NEVER completed (${JSON.stringify(ga)})`);
  }

  // ── 2c) Pure greetings/acks and questions in active Build session (EN & AR) stay completed with 0 nudges
  for (const [label, prompt] of [
    ["EN ack", "thanks a lot!"],
    ["AR ack", "شكراً جزيلاً تمام"],
    ["EN question", "how does main.py structure its tabs?"],
    ["AR question", "اشرح لي كيف تعمل الواجهة"],
  ]) {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg }, ui);
    g.taskState = { objective: "Build QR Studio", files: "app.py: done", nextStep: "", openIssue: "" };
    g.provider = {
      chatAuto: async (_m, onD) => {
        const t = "Sure — here is a concise answer explaining the current setup.";
        onD(t);
        return { content: t, finishReason: "stop" };
      },
    };
    await g.run(prompt);
    const nudged = ui.warns.some((w) => w.includes("narration without action"));
    assert(!nudged && g.turnOutcome === "completed", `rca-2c (${label}): no false nudge & completed (nudged=${nudged}, outcome=${g.turnOutcome})`);
  }

  // ── 3) Bounded post-observation FILE LOCKED unlock (1× allowed after live UI inspection, 2nd still blocked)
  {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg }, ui);
    const targetFile = path.join(cwd, "gui_app.py");
    g.tools.set("computer_tree", {
      spec: { name: "computer_tree", description: "tree", parameters: {} },
      run: async () => ({ output: "WINDOW [QR Studio] [ref=1] cluttered label" }),
    });
    g.tools.set("bash", {
      spec: { name: "bash", description: "bash", parameters: {} },
      run: async () => ({ output: "stdout:\n2 passed in 0.10s\nexit code: 0 (success)" }),
    });
    const script = [
      // Round 1: write gui_app.py
      `<mtool>{"name":"write","args":{"path":"gui_app.py","content":"v = 1\\n"}}</mtool>`,
      // Round 2: pytest passes → gui_app.py enters verifiedFiles (locked)
      `<mtool>{"name":"bash","args":{"command":"python -m pytest -q"}}</mtool>`,
      // Round 3: observe live UI with computer_tree → sets liveObservedAfterGreen = true
      `<mtool>{"name":"computer_tree","args":{"pid":123}}</mtool>`,
      // Round 4: refine gui_app.py → MUST BE UNLOCKED (budget 1 → 0)
      `<mtool>{"name":"write","args":{"path":"gui_app.py","content":"v = 2\\n"}}</mtool>`,
      // Round 5: pytest passes again → gui_app.py re-locked
      `<mtool>{"name":"bash","args":{"command":"python -m pytest -q"}}</mtool>`,
      // Round 6: observe again
      `<mtool>{"name":"computer_tree","args":{"pid":123}}</mtool>`,
      // Round 7: 2nd unprovoked rewrite → budget exhausted → MUST BE BLOCKED by FILE LOCKED!
      `<mtool>{"name":"write","args":{"path":"gui_app.py","content":"v = 3\\n"}}</mtool>`,
      "Done refining.",
    ];
    let i = 0;
    g.provider = {
      chatAuto: async (_m, onD) => {
        const t = script[Math.min(i++, script.length - 1)];
        onD(t);
        return { content: t, finishReason: "stop" };
      },
    };
    await g.run("build and refine gui_app.py");
    const diskContent = fs.readFileSync(targetFile, "utf8");
    const msgs = g.visibleMessages().map((m) => m.content).join("\n");
    assert(diskContent.trim() === "v = 2", `rca-3: 1st post-observation refinement succeeded (disk=${JSON.stringify(diskContent.trim())})`);
    assert(msgs.includes("FILE LOCKED"), "rca-3: 2nd post-observation rewrite blocked by FILE LOCKED (budget=1 enforced)");
  }

  // ── 4) No false ANALYSIS PARALYSIS on repeated __truncated or FILE LOCKED rounds
  {
    const ui = mkUi();
    const g = new Agent({ ...baseCfg, nativeTools: true, maxIterations: 10 }, ui);
    let calls = 0;
    g.provider = {
      chatTools: async () => {
        calls++;
        if (calls <= 5) {
          return {
            content: "",
            finishReason: "length",
            toolCalls: [{ id: `t${calls}`, name: "write", args: { path: "big.py", __truncated: true, __rawChars: 8000 } }],
          };
        }
        return { content: "Will split into smaller chunks.", finishReason: "stop", toolCalls: [] };
      },
    };
    await g.run("write big.py");
    const msgs = g.visibleMessages().map((m) => m.content).join("\n");
    assert(!msgs.includes("ANALYSIS PARALYSIS"), "rca-4: 5 truncated tool-call rounds NEVER trigger false ANALYSIS PARALYSIS");
    assert(msgs.includes("CUT OFF mid-string"), "rca-4: proper truncation guidance delivered instead");
  }

  // ── 5) Timeline TurnDeck hides synthetic 0.0s on restored sessions across all 4 styles
  {
    const code = fs.readFileSync(path.join(__dirname, "..", "ui", "timeline-cards.js"), "utf8");
    const mkEl = (tag) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: "",
        dataset: {},
        style: {},
        title: "",
        isConnected: true,
        children: [],
        _html: "",
        set innerHTML(v) { this._html = String(v); this.children = []; },
        get innerHTML() { return this._html + this.children.map((c) => c.innerHTML || c.textContent || "").join(""); },
        textContent: "",
        appendChild(c) { this.children.push(c); return c; },
        addEventListener() {},
        querySelector() { return { addEventListener() {}, textContent: "" }; },
        querySelectorAll() { return []; },
      };
      return el;
    };
    const sandbox = {
      window: {
        S: { lang: "en", timelineStyle: "rail" },
        T: { en: {}, ar: {} },
        scrollBottom() {},
      },
      document: {
        createElement: mkEl,
        getElementById: () => null,
        querySelector: () => null,
      },
      requestAnimationFrame: (fn) => { fn(); return 1; },
      cancelAnimationFrame() {},
      setInterval: () => 1,
      clearInterval() {},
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
    vm.runInNewContext(code, sandbox);
    const CanTimeline = sandbox.window.CanTimeline;

    // Restored (non-live) deck with 0ms duration across all 4 styles
    for (const style of ["rail", "stack", "bento", "story"]) {
      CanTimeline.reset();
      sandbox.window.S.timelineStyle = style;
      const host = mkEl("div");
      const deck = CanTimeline.ensureDeck(host, { live: false });
      deck.startedAt = 1000;
      deck.finishedAt = 1005; // 5ms replay
      deck.cards.push({ id: "c1", kind: "tool", title: "read app.py", status: "done", entries: [], meta: {}, durationMs: 0 });
      deck.expanded = false;
      deck.renderNow();
      const collapsedHtml = deck.el.innerHTML;
      deck.expanded = true;
      deck.renderNow();
      const expandedHtml = deck.el.innerHTML;
      assert(!collapsedHtml.includes("0.0s") && !expandedHtml.includes("0.0s"), `rca-5 (${style}): restored deck omits synthetic 0.0s`);
    }

    // Live deck or real duration (>= 100ms) STILL renders elapsed time normally
    CanTimeline.reset();
    sandbox.window.S.timelineStyle = "rail";
    const liveHost = mkEl("div");
    const liveDeck = CanTimeline.ensureDeck(liveHost, { live: true });
    liveDeck.startedAt = Date.now() - 2400;
    liveDeck.cards.push({ id: "c2", kind: "tool", title: "bash", status: "done", entries: [], meta: {} });
    liveDeck.renderNow();
    assert(liveDeck.elapsedText().endsWith("s"), `rca-5 (live): real duration renders normally (${liveDeck.elapsedText()})`);

    CanTimeline.reset();
    const histRealHost = mkEl("div");
    const histRealDeck = CanTimeline.ensureDeck(histRealHost, { live: false });
    histRealDeck.startedAt = 1000;
    histRealDeck.finishedAt = 4500; // 3.5s real stored duration
    assert(histRealDeck.elapsedText() === "3.5s", `rca-5 (restored real): real >=100ms duration preserved (${histRealDeck.elapsedText()})`);
  }

  fs.rmSync(cwd, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
