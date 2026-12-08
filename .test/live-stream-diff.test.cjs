#!/usr/bin/env node
"use strict";

/**
 * Live Streaming Diff (Collapsed-by-Default) — Unit, Integration & UI Tests
 *
 * Covers:
 *  1) extractToolStreamPreview(): partial JSON parsing for write (create/append),
 *     single edit, multi-hunk edit ({ edits: [...] }), escape sequences,
 *     incomplete paths, and non-edit tool rejection.
 *  2) createToolStreamTracker(): throttling, deduplication, and trailing flush().
 *  3) ServerUi.toolStreamPreview() + telemetry SKIP_TYPES exclusion.
 *  4) End-to-end Agent.run() streaming write/edit via mocked chatToolsStream
 *     onToolCallDelta -> ui.toolStreamPreview -> toolStarted -> toolDone.
 *  5) TurnDeck UI lifecycle (collapsed by default, live +N -M badge next to
 *     filename, zero auto-expand, manual click opens live stream drawer,
 *     addTool adopts streaming card in-place without duplicates, finishTool
 *     transitions to settled server diff, errorTool/settleStaleRunning cleanup,
 *     and all 4 timeline styles: rail, stack, bento, story).
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { extractToolStreamPreview, createToolStreamTracker } = require("../dist/agent/tool-stream-diff.js");
const { Agent } = require("../dist/agent/agent.js");
const { ServerUi } = require("../dist/server/ui.js");
const T = require("../dist/server/telemetry.js");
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

/* ── Minimal DOM mock for testing ui/timeline-cards.js in Node ── */
function createMockDom() {
  class MockClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFromString(str) {
      this._set = new Set(String(str || "").split(/\s+/).filter(Boolean));
    }
    add(...cls) { for (const c of cls) if (c) this._set.add(c); }
    remove(...cls) { for (const c of cls) this._set.delete(c); }
    contains(c) { return this._set.has(c); }
    toString() { return [...this._set].join(" "); }
  }

  class MockElement {
    constructor(tag) {
      this.tagName = String(tag || "DIV").toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.attributes = {};
      this.style = {};
      this.classList = new MockClassList(this);
      this._innerHTML = "";
      this._textContent = "";
      this._listeners = new Map();
      this.isConnected = true;
      this.scrollTop = 0;
      this.scrollHeight = 120;
    }
    get className() { return this.classList.toString(); }
    set className(v) { this.classList._syncFromString(v); }
    get textContent() { return this._textContent; }
    set textContent(v) { this._textContent = String(v ?? ""); }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) {
      this._innerHTML = String(v ?? "");
      this.children = [];
      // Parse lightweight structural nodes needed by TurnDeck tests
      if (this._innerHTML.includes("ct-card-head")) {
        const head = new MockElement("button");
        head.className = "ct-card-head";
        const body = new MockElement("div");
        body.className = "ct-card-body";
        const titleMatch = /class="ct-card-title">([^<]*)</.exec(this._innerHTML);
        const titleEl = new MockElement("span");
        titleEl.className = "ct-card-title";
        titleEl.textContent = titleMatch ? titleMatch[1] : "";
        head.appendChild(titleEl);
        if (this._innerHTML.includes("ct-b-diff-live")) {
          const badge = new MockElement("span");
          badge.className = "ct-badge ct-b-diff ct-b-diff-live";
          const addM = /class="t-add">([^<]*)</.exec(this._innerHTML);
          const remM = /class="t-rem">([^<]*)</.exec(this._innerHTML);
          const addEl = new MockElement("span");
          addEl.className = "t-add";
          addEl.textContent = addM ? addM[1] : "+0";
          const remEl = new MockElement("span");
          remEl.className = "t-rem";
          remEl.textContent = remM ? remM[1] : "-0";
          badge.appendChild(addEl);
          badge.appendChild(remEl);
          head.appendChild(badge);
        }
        this.appendChild(head);
        this.appendChild(body);
      } else if (this._innerHTML.includes("ct-bento-toggle")) {
        const btn = new MockElement("button");
        btn.className = "ct-bento-toggle";
        this.appendChild(btn);
      } else if (this._innerHTML.includes("ct-fold-btn")) {
        const btn = new MockElement("button");
        btn.className = "ct-fold-btn";
        this.appendChild(btn);
      } else if (this._innerHTML.includes("ct-deck-front")) {
        const btn = new MockElement("button");
        btn.className = "ct-deck-front";
        this.appendChild(btn);
      }
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    replaceChild(next, prev) {
      const idx = this.children.indexOf(prev);
      if (idx >= 0) {
        next.parentNode = this;
        this.children[idx] = next;
      }
      return prev;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    click() {
      for (const fn of this._listeners.get("click") || []) fn({ target: this });
    }
    _matchesSimple(sel) {
      const s = sel.trim();
      if (s.startsWith("[data-card-id=")) {
        const val = s.slice('[data-card-id="'.length, -2);
        return this.dataset.cardId === val;
      }
      if (s.startsWith(".")) return this.classList.contains(s.slice(1));
      return false;
    }
    querySelector(selector) {
      const parts = selector.split(",").map((p) => p.trim());
      for (const part of parts) {
        const chain = part.split(/\s+/).filter(Boolean);
        const found = this._queryChain(chain, 0);
        if (found) return found;
      }
      return null;
    }
    _queryChain(chain, idx) {
      const sel = chain[idx];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch._matchesSimple(sel)) {
            if (idx === chain.length - 1) return ch;
            const deeper = ch._queryChain(chain, idx + 1);
            if (deeper) return deeper;
          }
          const nested = walk(ch);
          if (nested) return nested;
        }
        return null;
      };
      return walk(this);
    }
  }

  return {
    MockElement,
    document: {
      createElement: (tag) => new MockElement(tag),
      getElementById: () => null,
    },
  };
}

async function main() {
  // ── 1) extractToolStreamPreview unit tests
  {
    assert(extractToolStreamPreview("r1:0", "bash", '{"command":"ls"}') === null, "1a: ignores non-edit tool (bash)");
    assert(extractToolStreamPreview("r1:0", "read", '{"path":"a.js"}') === null, "1b: ignores non-edit tool (read)");
    assert(extractToolStreamPreview("r1:0", "write", '{"path":"src/incomp') === null, "1c: returns null before path string closes");

    // Partial write (unterminated content string + escapes)
    const p1 = extractToolStreamPreview(
      "r1:0",
      "write",
      '{"path":"./src/app.js","content":"const a = 1;\\nconst b = \\"hi\\";\\nconsole.log(a, b'
    );
    assert(p1 !== null && p1.path === "src/app.js", "1d: normalizes ./ prefix and extracts closed path");
    assert(p1 && p1.added === 3 && p1.removed === 0 && p1.append === false, "1e: counts 3 streamed lines on partial write");
    assert(
      p1 && p1.previewRows.length === 3 && p1.previewRows[1].t === 'const b = "hi";' && p1.previewRows[2].t === "console.log(a, b",
      "1f: unescapes \\n and \\\" cleanly in previewRows"
    );

    // Append mode write
    const pAppend = extractToolStreamPreview(
      "r1:1",
      "write",
      '{"path":"index.html","append":true,"content":"<section>\\n  <h2>Live</h2>\\n</section>"}'
    );
    assert(pAppend && pAppend.append === true && pAppend.added === 3 && pAppend.removed === 0, "1g: detects append: true on write");

    // Partial single edit (oldString complete, newString still streaming)
    const pEdit = extractToolStreamPreview(
      "r2:0",
      "edit",
      '{"path":"src/server.ts","oldString":"const port = 3000;\\nlisten(port);","newString":"const port = Number(process.env.PORT || 3000);\\nconst host = \\"127.0.0.1\\";\\nlisten(port, host'
    );
    assert(pEdit && pEdit.removed === 2 && pEdit.added === 3, "1h: partial single edit counts removed=2, added=3 live");
    assert(
      pEdit && pEdit.previewRows.filter((r) => r.k === "del").length === 2 && pEdit.previewRows.filter((r) => r.k === "add").length === 3,
      "1i: partial single edit emits del + add previewRows"
    );

    // Partial multi-hunk edit ({ edits: [...] })
    const pMulti = extractToolStreamPreview(
      "r2:1",
      "edit",
      '{"path":"src/ui.ts","edits":[{"oldString":"a\\nb","newString":"a1\\nb1\\nc1"},{"oldString":"x","newString":"x1\\ny1'
    );
    assert(pMulti && pMulti.removed === 3 && pMulti.added === 5, "1j: multi-hunk partial edit sums removed=3 and added=5 across hunks");
    assert(pMulti && pMulti.previewRows.some((r) => r.k === "sep"), "1k: multi-hunk edit inserts hunk separator row");

    // Unicode escape handling (\u0041 -> A)
    const pUni = extractToolStreamPreview("r2:2", "write", '{"path":"u.txt","content":"\\u0041\\u0042"}');
    assert(pUni && pUni.previewRows[0] && pUni.previewRows[0].t === "AB", "1l: decodes \\uXXXX unicode escapes");
  }

  // ── 2) createToolStreamTracker throttling, dedup, and flush
  {
    const emitted = [];
    const tracker = createToolStreamTracker("r1", (p) => emitted.push(p), 5000);
    tracker.onDelta({ index: 0, name: "write", argsStr: '{"path":"a.js","content":"line1' });
    // Second delta immediately (within throttle window) -> buffered, not emitted yet
    tracker.onDelta({ index: 0, name: "write", argsStr: '{"path":"a.js","content":"line1\\nline2' });
    // Third delta with identical counts & bytes -> should dedup
    tracker.onDelta({ index: 0, name: "write", argsStr: '{"path":"a.js","content":"line1\\nline2\\nline3"}' });
    assert(emitted.length === 1 && emitted[0].added === 1, "2a: first delta emits immediately; rapid deltas are throttled");
    tracker.flush();
    assert(emitted.length === 2 && emitted[1].added === 3, "2b: flush() delivers final trailing snapshot");
    // Second flush with no new changes -> deduped
    tracker.flush();
    assert(emitted.length === 2, "2c: repeated flush() is a no-op (deduplicated)");
  }

  // ── 3) ServerUi.toolStreamPreview + telemetry exclusion
  {
    const sse = [];
    const ui = new ServerUi((ev) => sse.push(ev));
    ui.toolStreamPreview({
      key: "r1:0",
      name: "write",
      path: "src/app.js",
      added: 12,
      removed: 0,
      bytes: 340,
      append: false,
      previewRows: [{ k: "add", t: "export const ok = true;" }],
    });
    assert(
      sse.length === 1 && sse[0].type === "tool-stream-diff" && sse[0].path === "src/app.js" && sse[0].added === 12,
      "3a: ServerUi.toolStreamPreview emits tool-stream-diff SSE event"
    );

    const tmpTel = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-live-tel-"));
    try {
      const rec = T.createTurnRecorder(tmpTel, "stream diff test");
      rec.record(sse[0]);
      rec.record({ type: "done", stopped: false, outcome: "completed" });
      const sum = rec.endTurn("s.json");
      const evs = T.readTurn(tmpTel, sum.file);
      assert(!evs.some((e) => e.type === "tool-stream-diff"), "3b: telemetry skips tool-stream-diff streaming frames");
    } finally {
      try { fs.rmSync(tmpTel, { recursive: true, force: true }); } catch {}
    }
  }

  // ── 4) End-to-end Agent.run() with streaming onToolCallDelta
  {
    const origCwd = getCwd();
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-live-e2e-"));
    setWorkspace(ws);
    try {
      const timeline = [];
      let round = 0;
      const mockProvider = {
        async chatToolsStream(_msgs, _tools, _onDelta, _onThought, _signal, onToolCallDelta) {
          round++;
          if (round === 1) {
            const chunks = [
              '{"path":"hello.js","content":"const x = 1;',
              '\\nconst y = 2;',
              '\\nconsole.log(x + y);"}',
            ];
            let acc = "";
            for (const ch of chunks) {
              acc += ch;
              if (onToolCallDelta) onToolCallDelta({ index: 0, id: "call_1", name: "write", argsStr: acc });
            }
            return {
              content: "",
              toolCalls: [{ id: "call_1", name: "write", args: { path: "hello.js", content: "const x = 1;\nconst y = 2;\nconsole.log(x + y);" } }],
            };
          }
          return { content: "Created hello.js successfully.", toolCalls: [] };
        },
        async chat() { return "ok"; },
      };

      const ui = {
        assistantStreamStart() { return { onDelta() {}, end() {} }; },
        toolStreamPreview(p) { timeline.push({ type: "stream", path: p.path, added: p.added, removed: p.removed }); },
        toolStarted(n, a) { timeline.push({ type: "start", n, path: a?.path }); },
        toolStatus() {},
        toolDone(n, m) { timeline.push({ type: "done", n, add: m?.add, del: m?.del }); },
        toolError(n, e) { timeline.push({ type: "error", n, e }); },
        warn() {},
        approveTool: async () => true,
        renderMarkdown() {},
      };

      const agent = new Agent(
        {
          model: "test-model",
          baseURL: "http://127.0.0.1:8080/v1",
          apiKey: "",
          maxIterations: 5,
          nativeTools: true,
          contextCharLimit: 100_000,
          supervisorGuards: false,
          permissions: { write: "allow", edit: "allow", bash: "allow" },
        },
        ui,
      );
      agent.provider = mockProvider;

      await agent.run("create hello.js");
      const firstStreamIdx = timeline.findIndex((e) => e.type === "stream");
      const startIdx = timeline.findIndex((e) => e.type === "start");
      const doneIdx = timeline.findIndex((e) => e.type === "done");
      const streamEvents = timeline.filter((e) => e.type === "stream");
      assert(firstStreamIdx >= 0 && firstStreamIdx < startIdx && startIdx < doneIdx, "4a: toolStreamPreview fires BEFORE toolStarted and toolDone");
      assert(
        streamEvents.length >= 2 && streamEvents[0].added === 1 && streamEvents[streamEvents.length - 1].added === 3,
        "4b: live stream previews grow monotonically (+1 -> +3) and flush final count before tool execution"
      );
      assert(fs.existsSync(path.join(ws, "hello.js")), "4c: file written to disk cleanly");
    } finally {
      setWorkspace(origCwd);
      try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
    }
  }

  // ── 5) TurnDeck UI lifecycle (collapsed by default, live badge, manual open, adoption, all 4 styles)
  {
    const { document } = createMockDom();
    global.document = document;
    global.window = global;
    global.requestAnimationFrame = (fn) => { fn(); return 1; };
    global.cancelAnimationFrame = () => {};
    global.S = { lang: "en", timelineStyle: "rail", timelineAutoCollapse: true };
    global.buildDiffDetail = (name, args, meta, pathHint) => {
      const el = document.createElement("div");
      el.className = "t-detail";
      el.textContent = `FINAL:${pathHint}:${meta?.add ?? 0}/${meta?.del ?? 0}`;
      return el;
    };

    const { CanTimeline } = require("../ui/timeline-cards.js");
    CanTimeline.reset();
    const chat = document.createElement("div");
    const deck = CanTimeline.ensureDeck(chat, { live: true, expanded: true });

    // Stream frame 1 -> creates COLLAPSED card with live +4 -0 badge
    deck.updateStreamingEdit({
      key: "r1:0",
      name: "write",
      path: "src/engine.js",
      added: 4,
      removed: 0,
      bytes: 120,
      append: false,
      previewRows: [{ k: "add", t: "export function boot() {" }],
    });
    assert(deck.cards.length === 1 && deck.cards[0].kind === "edit", "5a: updateStreamingEdit creates 1 edit card");
    assert(deck.openCardIds.size === 0, "5b: streaming edit card is COLLAPSED by default");
    const cardEl = deck.el.querySelector(`[data-card-id="${deck.cards[0].id}"]`);
    assert(cardEl && !cardEl.classList.contains("open"), "5c: DOM card does not have .open class while streaming");
    assert(cardEl && cardEl.querySelector(".ct-b-diff-live .t-add")?.textContent === "+4", "5d: live badge renders +4 next to filename");

    // Stream frame 2 -> patches in place, STILL collapsed!
    deck.updateStreamingEdit({
      key: "r1:0",
      name: "write",
      path: "src/engine.js",
      added: 28,
      removed: 0,
      bytes: 880,
      append: false,
      previewRows: [{ k: "add", t: "export function boot() {" }, { k: "add", t: "  return true;" }],
    });
    assert(deck.openCardIds.size === 0 && !cardEl.classList.contains("open"), "5e: subsequent deltas NEVER auto-expand the card");
    assert(cardEl.querySelector(".ct-b-diff-live .t-add")?.textContent === "+28", "5f: live badge patches +28 in place without rebuilding");

    // User manually clicks card header -> opens live diff drawer
    cardEl.querySelector(".ct-card-head").click();
    assert(deck.openCardIds.has(deck.cards[0].id) && cardEl.classList.contains("open"), "5g: clicking header opens card on user demand");
    const bodyEl = cardEl.querySelector(".ct-card-body");
    assert(bodyEl && bodyEl.children.length === 1, "5h: opening streaming card populates live stream diff drawer");

    // tool-start arrives -> adopts the exact same streaming card in-place (zero duplicates, preserves open state)
    deck.addTool("t_write_1", "write", { path: "src/engine.js", content: "a\nb\nc" });
    assert(deck.cards.length === 1, "5i: addTool adopts streaming card in place (zero duplicate cards)");
    assert(deck.openCardIds.has(deck.cards[0].id), "5j: addTool preserves user's open/collapsed choice");

    // tool-done arrives -> clears streaming flag and switches to authoritative server diff
    deck.finishTool("t_write_1", { add: 31, del: 0, diff: [{ k: "add", n: 1, t: "ok" }] });
    assert(deck.cards[0].meta.streaming === false && deck.cards[0].status === "done", "5k: finishTool settles streaming flag and status");
    assert(deck.cards[0].badge === "+31 -0", "5l: finishTool locks onto authoritative server diff counts");

    // Truncated stream error recovery (errorTool when no tool-start ever arrived)
    deck.updateStreamingEdit({ key: "r2:0", name: "edit", path: "src/broken.js", added: 5, removed: 2, bytes: 90, previewRows: [] });
    deck.errorTool("t_missing", "max_tokens truncated");
    assert(deck.cards[1].status === "error" && deck.cards[1].meta.streaming === false, "5m: errorTool cleanly settles orphaned streaming card");

    // All 4 styles render cleanly with an active streaming edit card
    deck.updateStreamingEdit({ key: "r3:0", name: "edit", path: "src/style.css", added: 9, removed: 3, bytes: 200, previewRows: [{ k: "del", t: "a" }, { k: "add", t: "b" }] });
    let allStylesOk = true;
    for (const style of ["rail", "stack", "bento", "story"]) {
      global.S.timelineStyle = style;
      deck.expanded = true;
      try {
        deck.renderNow();
      } catch (e) {
        allStylesOk = false;
        console.error("Style render failed:", style, e);
      }
    }
    assert(allStylesOk, "5n: all 4 timeline styles (rail, stack, bento, story) render streaming diff cards cleanly");

    // Static contract check on ui/app.js SSE wiring
    const appSrc = fs.readFileSync(path.resolve(__dirname, "..", "ui", "app.js"), "utf8");
    assert(
      appSrc.includes('case "tool-stream-diff":') && appSrc.includes("deck.updateStreamingEdit(ev)"),
      "5o: ui/app.js wires tool-stream-diff SSE events to TurnDeck.updateStreamingEdit"
    );
  }

  console.log(`\nLive Stream Diff tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
