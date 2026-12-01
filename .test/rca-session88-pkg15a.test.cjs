/* Package 15 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for phantom [ref=N] markers in browser_snapshot (cdp.ts):
 * Live validation (`inventory_pulse`, 360s-800s) proved that interactive elements
 * inside hidden modals (no entry in layout.nodeIndex -> centers.get(i) === undefined)
 * STILL printed `[2] input "SKU"` in browser_snapshot WITHOUT inserting 2 into `refs`,
 * causing a 22-round "stale ref" spiral!
 *
 * Tests:
 *  1. MANDATORY NEGATIVE TEST: browser_snapshot MUST NOT print `[N]` for any
 *     interactive element that lacks a layout box (centers.get(i) === undefined).
 *     100% of printed `[N]` markers MUST exist in snap.refs!
 *  2. Visible interactive elements before and after hidden elements still get valid,
 *     contiguous clickable refs in snap.refs.
 *  3. End-to-end via makeBrowserTools: EVERY `[N]` marker printed by browser_snapshot
 *     succeeds when clicked via browser_click (ZERO "unknown or stale ref" errors).
 *  4. 400-ref cap invariant: elements beyond the 400-ref cap NEVER print phantom `[N]`
 *     markers missing from snap.refs.
 */
"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CdpBrowser } = require("../dist/plugins/browser/cdp.js");
const { makeBrowserTools, shutdownBrowser } = require("../dist/plugins/browser/tools.js");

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

function encodeWsText(str) {
  const payload = Buffer.from(str, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function createWsDecoder(onText) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const need = offset + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.subarray(offset + (masked ? 4 : 0), need);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i & 3];
        payload = unmasked;
      }
      buf = buf.subarray(need);
      if (opcode === 0x01) onText(payload.toString("utf8"));
    }
  };
}

/** Exact DOMSnapshot shape for a page with visible buttons AND a display:none modal
 *  (Chromium omits display:none elements from layout.nodeIndex so centers.get(i) is undefined). */
function makeHiddenModalSnapshot() {
  const strings = [
    "",
    "#DOCUMENT",
    "HTML",
    "BODY",
    "BUTTON",
    "#TEXT",
    "+ Add Item",
    "DIV",
    "INPUT",
    "placeholder",
    "SKU",
    "Save",
    "Refresh",
  ];
  // Nodes:
  // 0: #DOCUMENT (parent -1)
  // 1: HTML (parent 0)
  // 2: BODY (parent 1)
  // 3: BUTTON "+ Add Item" (parent 2)  <-- VISIBLE (in layout)
  // 4: #TEXT "+ Add Item" (parent 3)
  // 5: DIV hidden modal (parent 2)     <-- HIDDEN (NOT in layout)
  // 6: INPUT placeholder="SKU" (parent 5) <-- HIDDEN (NOT in layout!)
  // 7: BUTTON "Save" (parent 5)        <-- HIDDEN (NOT in layout!)
  // 8: #TEXT "Save" (parent 7)
  // 9: BUTTON "Refresh" (parent 2)     <-- VISIBLE (in layout)
  // 10: #TEXT "Refresh" (parent 9)
  return {
    strings,
    documents: [
      {
        nodes: {
          parentIndex: [-1, 0, 1, 2, 3, 2, 5, 5, 7, 2, 9],
          nodeType: [9, 1, 1, 1, 3, 1, 1, 1, 3, 1, 3],
          nodeName: [1, 2, 3, 4, 5, 7, 8, 4, 5, 4, 5],
          nodeValue: [0, 0, 0, 0, 6, 0, 0, 0, 11, 0, 12],
          attributes: [[], [], [], [], [], [], [9, 10], [], [], [], []],
        },
        layout: {
          // Only visible nodes 2 (BODY), 3 ("+ Add Item"), and 9 ("Refresh") have layout boxes!
          nodeIndex: [2, 3, 9],
          bounds: [
            [0, 0, 1280, 720],
            [20, 20, 120, 36],
            [160, 20, 90, 36],
          ],
        },
      },
    ],
  };
}

/** Snapshot with 405 visible buttons to test the 400-ref cap invariant */
function makeOver400ButtonsSnapshot() {
  const strings = ["", "#DOCUMENT", "HTML", "BODY", "BUTTON", "#TEXT"];
  const parentIndex = [-1, 0, 1];
  const nodeType = [9, 1, 1];
  const nodeName = [1, 2, 3];
  const nodeValue = [0, 0, 0];
  const attributes = [[], [], []];
  const layoutNodeIndex = [2];
  const layoutBounds = [[0, 0, 1280, 2000]];

  for (let b = 0; b < 405; b++) {
    const labelIdx = strings.length;
    strings.push(`Btn ${b}`);
    const btnIdx = parentIndex.length;
    parentIndex.push(2);
    nodeType.push(1);
    nodeName.push(4);
    nodeValue.push(0);
    attributes.push([]);
    layoutNodeIndex.push(btnIdx);
    layoutBounds.push([10, 10 + b * 4, 80, 20]);

    parentIndex.push(btnIdx);
    nodeType.push(3);
    nodeName.push(5);
    nodeValue.push(labelIdx);
    attributes.push([]);
  }
  return {
    strings,
    documents: [
      {
        nodes: { parentIndex, nodeType, nodeName, nodeValue, attributes },
        layout: { nodeIndex: layoutNodeIndex, bounds: layoutBounds },
      },
    ],
  };
}

async function startMockCdpServer(snapshotProvider) {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const port = server.address().port;
    if (req.url === "/json/version") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/mock` }));
      return;
    }
    if (req.url === "/json/list") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify([{ id: "T1", type: "page", title: "Inventory Pulse", url: "http://127.0.0.1:8002/" }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    const accept = crypto
      .createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);
    const decode = createWsDecoder((text) => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      let result = {};
      if (msg.method === "Target.attachToTarget") {
        result = { sessionId: "SID-1" };
      } else if (msg.method === "DOMSnapshot.captureSnapshot") {
        result = snapshotProvider();
      } else if (msg.method === "Runtime.evaluate") {
        const expr = String(msg.params?.expression ?? "");
        if (expr.includes("location.href")) {
          result = { result: { value: { url: "http://127.0.0.1:8002/", title: "Inventory Pulse" } } };
        } else {
          result = {
            result: {
              value: { bodyTextLen: 50, totalImgs: 0, visibleImgs: 0, brokenImgs: [], hiddenImgs: 0, overflowPx: 0 },
            },
          };
        }
      }
      socket.write(encodeWsText(JSON.stringify({ id: msg.id, result })));
    });
    socket.on("data", decode);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    async close() {
      for (const s of sockets) {
        try {
          s.destroy();
        } catch {
          /* ignore */
        }
      }
      await new Promise((r) => server.close(r));
    },
  };
}

function extractPrintedRefs(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const m = /^\s*\[(\d+)\]\s+/.exec(line);
    if (m) out.push(Number(m[1]));
  }
  return out;
}

(async () => {
  /* ── 1 & 2) MANDATORY NEGATIVE TEST: hidden modal elements without centers.get(i) NEVER get [ref=N] ── */
  {
    const mock = await startMockCdpServer(() => makeHiddenModalSnapshot());
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const { sessionId } = await b.ensurePageSession("T1");
      const snap = await b.captureDomSnapshot(sessionId);
      const printed = extractPrintedRefs(snap.text);
      const invalidRefs = printed.filter((n) => !snap.refs.has(n));

      assert(
        invalidRefs.length === 0,
        `MANDATORY NEGATIVE: 100% of printed [ref=N] markers exist in snap.refs (printed=${JSON.stringify(printed)}, invalid=${JSON.stringify(invalidRefs)})`,
      );
      assert(
        !/\[\d+\]\s+input\s+"SKU"/.test(snap.text) && !/\[\d+\]\s+button\s+"Save"/.test(snap.text),
        `MANDATORY NEGATIVE: hidden modal input "SKU" and button "Save" (no centers) do NOT get [ref=N] markers (text=${snap.text.replace(/\n/g, " | ")})`,
      );
      assert(
        printed.length === 2 &&
          snap.refs.size === 2 &&
          /\[\d+\]\s+button\s+"\+ Add Item"/.test(snap.text) &&
          /\[\d+\]\s+button\s+"Refresh"/.test(snap.text),
        `visible buttons "+ Add Item" and "Refresh" still get valid clickable refs (printed=${JSON.stringify(printed)}, refsSize=${snap.refs.size})`,
      );
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 3) End-to-end via makeBrowserTools: clicking EVERY printed ref succeeds (0 stale ref errors) ── */
  {
    const mock = await startMockCdpServer(() => makeHiddenModalSnapshot());
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg15a-"));
    const tools = makeBrowserTools({
      headless: () => true,
      workspace: () => ws,
      engine: () => "cdp",
      cdpEndpoint: () => mock.endpoint,
    });
    const byName = (n) => tools.find((t) => t.spec.name === n);
    const ctx = { requestApproval: async () => true };

    try {
      const snapRes = await byName("browser_snapshot").run({}, ctx);
      const printed = extractPrintedRefs(snapRes.output);
      const clickErrors = [];
      for (const ref of printed) {
        const res = await byName("browser_click").run({ ref }, ctx);
        if (res.output.startsWith("ERROR:")) clickErrors.push(`ref=${ref}: ${res.output}`);
      }
      assert(
        printed.length === 2 && clickErrors.length === 0,
        `e2e browser_snapshot -> browser_click succeeds on 100% of printed refs (printed=${JSON.stringify(printed)}, errors=${JSON.stringify(clickErrors)})`,
      );
    } finally {
      shutdownBrowser();
      await mock.close();
      try {
        fs.rmSync(ws, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  /* ── 4) 400-ref cap invariant: no phantom [ref=400+] printed without entry in snap.refs ── */
  {
    const mock = await startMockCdpServer(() => makeOver400ButtonsSnapshot());
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const { sessionId } = await b.ensurePageSession("T1");
      const snap = await b.captureDomSnapshot(sessionId);
      const printed = extractPrintedRefs(snap.text);
      const invalidRefs = printed.filter((n) => !snap.refs.has(n));
      assert(
        invalidRefs.length === 0 && snap.refs.size <= 400,
        `400-ref cap invariant: zero phantom refs printed beyond cap (printed=${printed.length}, refs=${snap.refs.size}, invalid=${invalidRefs.length})`,
      );
    } finally {
      b.kill();
      await mock.close();
    }
  }

  console.log(`\nrca-session88-pkg15a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
