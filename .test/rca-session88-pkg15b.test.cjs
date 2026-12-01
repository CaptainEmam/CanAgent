/* Package 15 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for browser_key F5 / ctrl+r / ctrl+shift+r reload & stale error buckets
 * (inventory_pulse live run 1162s-1877s: F5/ctrl+shift+r sent raw Input.dispatchKeyEvent,
 * which neither reloaded headless Chromium nor cleared consoleErrors, wasting 16 rounds!)
 *
 * Tests:
 *  1. browser_key with F5 / ctrl+r / ctrl+shift+r calls CDP Page.reload (NOT Input.dispatchKeyEvent),
 *     and ctrl+shift+r / ctrl+f5 sets ignoreCache: true.
 *  2. CdpBrowser.reload(sessionId, ignoreCache) clears consoleErrors, networkErrors, and dialogs.
 *  3. Integration scenario: browser_snapshot (shows old JS error) -> browser_key(F5) ->
 *     browser_snapshot ([DOM HEALTH] OK, old JS error gone!).
 *  4. Negative test: browser_key with Enter / Tab does NOT call Page.reload and sends
 *     Input.dispatchKeyEvent as usual.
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
  if (len < 126) header = Buffer.from([0x81, len]);
  else if (len < 65536) {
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

function makeSimpleSnapshot() {
  return {
    strings: ["", "#DOCUMENT", "HTML", "BODY", "H1", "#TEXT", "Inventory Pulse"],
    documents: [
      {
        nodes: {
          parentIndex: [-1, 0, 1, 2, 3],
          nodeType: [9, 1, 1, 1, 3],
          nodeName: [1, 2, 3, 4, 5],
          nodeValue: [0, 0, 0, 0, 6],
          attributes: [[], [], [], [], []],
        },
        layout: {
          nodeIndex: [2, 3],
          bounds: [
            [0, 0, 1280, 720],
            [10, 10, 200, 40],
          ],
        },
      },
    ],
  };
}

async function startMockCdpServer() {
  const sockets = new Set();
  const recorded = [];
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
      recorded.push({ method: msg.method, params: msg.params || {}, sessionId: msg.sessionId });
      let result = {};
      if (msg.method === "Target.attachToTarget") {
        result = { sessionId: "SID-1" };
      } else if (msg.method === "DOMSnapshot.captureSnapshot") {
        result = makeSimpleSnapshot();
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
    recorded,
    clearRecorded() {
      recorded.length = 0;
    },
    pushEvent(method, params, sessionId) {
      const frame = encodeWsText(JSON.stringify({ method, params, sessionId }));
      for (const s of sockets) {
        try {
          s.write(frame);
        } catch {
          /* ignore */
        }
      }
    },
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

(async () => {
  /* ── 1) CdpBrowser.reload(sessionId, ignoreCache) clears consoleErrors, networkErrors, dialogs ── */
  {
    const mock = await startMockCdpServer();
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const { sessionId } = await b.ensurePageSession("T1");
      mock.pushEvent(
        "Runtime.exceptionThrown",
        { exceptionDetails: { text: "Uncaught", lineNumber: 101, exception: { description: "TypeError: items.filter is not a function" } } },
        sessionId,
      );
      mock.pushEvent(
        "Network.responseReceived",
        { response: { status: 500, statusText: "Internal Server Error", url: "http://127.0.0.1:8002/api/items" } },
        sessionId,
      );
      mock.pushEvent("Page.javascriptDialogOpening", { type: "alert", message: "old alert" }, sessionId);
      await new Promise((r) => setTimeout(r, 40));

      assert(
        b.getConsoleErrors(sessionId).length === 1 &&
          b.getNetworkErrors(sessionId).length === 1 &&
          b.getDialogs(sessionId).length === 1,
        "precondition: consoleErrors, networkErrors, and dialogs captured before reload",
      );

      mock.clearRecorded();
      await b.reload(sessionId, true);
      const reloadCall = mock.recorded.find((r) => r.method === "Page.reload");
      assert(
        Boolean(reloadCall) && reloadCall.params.ignoreCache === true,
        `CdpBrowser.reload(sid, true) passes ignoreCache: true to Page.reload (got ${JSON.stringify(reloadCall?.params)})`,
      );
      assert(
        b.getConsoleErrors(sessionId).length === 0 &&
          b.getNetworkErrors(sessionId).length === 0 &&
          b.getDialogs(sessionId).length === 0,
        `CdpBrowser.reload() clears consoleErrors (${b.getConsoleErrors(sessionId).length}), networkErrors (${b.getNetworkErrors(sessionId).length}), dialogs (${b.getDialogs(sessionId).length})`,
      );
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 2, 3, 4) browser_key F5 / ctrl+r / ctrl+shift+r + integration + negative Enter/Tab ── */
  {
    const mock = await startMockCdpServer();
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg15b-"));
    const tools = makeBrowserTools({
      headless: () => true,
      workspace: () => ws,
      engine: () => "cdp",
      cdpEndpoint: () => mock.endpoint,
    });
    const byName = (n) => tools.find((t) => t.spec.name === n);
    const ctx = { requestApproval: async () => true };

    try {
      // Seed a live JS error before first snapshot
      await byName("browser_snapshot").run({}, ctx);
      mock.pushEvent(
        "Runtime.exceptionThrown",
        { exceptionDetails: { text: "Uncaught", lineNumber: 101, exception: { description: "TypeError: items.filter is not a function" } } },
        "SID-1",
      );
      await new Promise((r) => setTimeout(r, 40));

      const snapBefore = await byName("browser_snapshot").run({}, ctx);
      assert(
        snapBefore.output.includes("items.filter is not a function") && snapBefore.meta?.domHealthOk === false,
        "integration precondition: browser_snapshot #1 reports old JS TypeError",
      );

      // Press F5 -> MUST call Page.reload (NOT Input.dispatchKeyEvent) and clear error!
      mock.clearRecorded();
      const f5Res = await byName("browser_key").run({ key: "F5" }, ctx);
      const f5Reload = mock.recorded.find((r) => r.method === "Page.reload");
      const f5KeyEv = mock.recorded.find((r) => r.method === "Input.dispatchKeyEvent");
      assert(
        Boolean(f5Reload) && !f5KeyEv && /reload/i.test(f5Res.output),
        `browser_key F5 invokes Page.reload instead of Input.dispatchKeyEvent (reload=${Boolean(f5Reload)}, keyEv=${Boolean(f5KeyEv)}, out=${f5Res.output})`,
      );

      // Snapshot #2 after F5 -> MUST be clean [DOM HEALTH] OK!
      const snapAfter = await byName("browser_snapshot").run({}, ctx);
      assert(
        snapAfter.output.includes("[DOM HEALTH] OK") &&
          !snapAfter.output.includes("items.filter") &&
          snapAfter.meta?.domHealthOk === true,
        `integration: browser_snapshot #2 after F5 clears stale JS error and reports [DOM HEALTH] OK (preview=${snapAfter.meta?.outputPreview})`,
      );

      // ctrl+r -> invokes Page.reload
      mock.clearRecorded();
      await byName("browser_key").run({ key: "ctrl+r" }, ctx);
      assert(
        mock.recorded.some((r) => r.method === "Page.reload") &&
          !mock.recorded.some((r) => r.method === "Input.dispatchKeyEvent"),
        "browser_key ctrl+r invokes Page.reload without Input.dispatchKeyEvent",
      );

      // ctrl+shift+r -> invokes Page.reload with ignoreCache: true
      mock.clearRecorded();
      await byName("browser_key").run({ key: "ctrl+shift+r" }, ctx);
      const hardReload = mock.recorded.find((r) => r.method === "Page.reload");
      assert(
        Boolean(hardReload) && hardReload.params.ignoreCache === true && !mock.recorded.some((r) => r.method === "Input.dispatchKeyEvent"),
        `browser_key ctrl+shift+r invokes Page.reload with ignoreCache=true (params=${JSON.stringify(hardReload?.params)})`,
      );

      // Negative test: Enter and Tab do NOT call Page.reload and DO call Input.dispatchKeyEvent
      mock.clearRecorded();
      await byName("browser_key").run({ key: "Enter" }, ctx);
      await byName("browser_key").run({ key: "Tab" }, ctx);
      assert(
        !mock.recorded.some((r) => r.method === "Page.reload") &&
          mock.recorded.some((r) => r.method === "Input.dispatchKeyEvent"),
        "NEGATIVE TEST: browser_key Enter/Tab does NOT invoke Page.reload and sends Input.dispatchKeyEvent normally",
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

  console.log(`\nrca-session88-pkg15b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
