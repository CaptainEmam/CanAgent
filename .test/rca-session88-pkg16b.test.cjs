/* Package 16 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for benign /favicon.ico 404 leaking through Log.entryAdded and
 * Runtime.consoleAPICalled into consoleErrors (clinic_queue live run 473.8s).
 *
 * Tests:
 *  1. Log.entryAdded with 404 on /favicon.ico is ignored (consoleErrors stays empty).
 *  2. Runtime.consoleAPICalled with 404 on /favicon.ico is ignored (consoleErrors stays empty).
 *  3. Integration: browser_snapshot stays `[DOM HEALTH] OK` with domHealthOk === true
 *     when only /favicon.ico 404 occurs.
 *  4. Regression: real 404 on /api/queue via Log.entryAdded AND real JS TypeError via
 *     Runtime.exceptionThrown ARE still recorded (domHealthOk === false).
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
    strings: ["", "#DOCUMENT", "HTML", "BODY", "H1", "#TEXT", "Clinic Queue"],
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
  const server = http.createServer((req, res) => {
    const port = server.address().port;
    if (req.url === "/json/version") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/mock` }));
      return;
    }
    if (req.url === "/json/list") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify([{ id: "T1", type: "page", title: "Clinic Queue", url: "http://127.0.0.1:8003/" }]));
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
      if (msg.method === "Target.attachToTarget") result = { sessionId: "SID-1" };
      else if (msg.method === "DOMSnapshot.captureSnapshot") result = makeSimpleSnapshot();
      else if (msg.method === "Runtime.evaluate") {
        const expr = String(msg.params?.expression ?? "");
        if (expr.includes("location.href")) {
          result = { result: { value: { url: "http://127.0.0.1:8003/", title: "Clinic Queue" } } };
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
  return {
    endpoint: `http://127.0.0.1:${server.address().port}`,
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
  /* ── 1 & 2) Log.entryAdded and Runtime.consoleAPICalled ignore benign /favicon.ico 404 ── */
  {
    const mock = await startMockCdpServer();
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const { sessionId } = await b.ensurePageSession("T1");
      mock.pushEvent(
        "Log.entryAdded",
        {
          entry: {
            level: "error",
            text: "Failed to load resource: the server responded with a status of 404 (Not Found)",
            url: "http://127.0.0.1:8003/favicon.ico",
          },
        },
        sessionId,
      );
      mock.pushEvent(
        "Runtime.consoleAPICalled",
        {
          type: "error",
          args: [{ value: "Failed to load resource: 404 (Not Found) http://127.0.0.1:8003/favicon.ico" }],
        },
        sessionId,
      );
      mock.pushEvent(
        "Network.responseReceived",
        { response: { status: 404, statusText: "Not Found", url: "http://127.0.0.1:8003/favicon.ico" } },
        sessionId,
      );
      await new Promise((r) => setTimeout(r, 40));

      assert(
        b.getConsoleErrors(sessionId).length === 0,
        `Log.entryAdded & Runtime.consoleAPICalled ignore /favicon.ico 404 (got ${JSON.stringify(b.getConsoleErrors(sessionId))})`,
      );
      assert(
        b.getNetworkErrors(sessionId).length === 0,
        `Network.responseReceived continues ignoring /favicon.ico 404 (got ${JSON.stringify(b.getNetworkErrors(sessionId))})`,
      );
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 3 & 4) Integration: browser_snapshot stays OK on favicon.ico 404, STILL catches real errors ── */
  {
    const mock = await startMockCdpServer();
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg16b-"));
    const tools = makeBrowserTools({
      headless: () => true,
      workspace: () => ws,
      engine: () => "cdp",
      cdpEndpoint: () => mock.endpoint,
    });
    const byName = (n) => tools.find((t) => t.spec.name === n);
    const ctx = { requestApproval: async () => true };

    try {
      await byName("browser_snapshot").run({}, ctx);
      // Push ONLY favicon.ico 404 via Log.entryAdded
      mock.pushEvent(
        "Log.entryAdded",
        {
          entry: {
            level: "error",
            text: "Failed to load resource: the server responded with a status of 404 (Not Found)",
            url: "http://127.0.0.1:8003/favicon.ico",
          },
        },
        "SID-1",
      );
      await new Promise((r) => setTimeout(r, 40));

      const snapClean = await byName("browser_snapshot").run({}, ctx);
      assert(
        snapClean.output.includes("[DOM HEALTH] OK") && snapClean.meta?.domHealthOk === true,
        `integration: browser_snapshot reports [DOM HEALTH] OK & domHealthOk=true on /favicon.ico 404 only (preview=${snapClean.meta?.outputPreview})`,
      );

      // Now push a REAL API 404 + REAL JS TypeError -> MUST still be caught!
      mock.pushEvent(
        "Log.entryAdded",
        {
          entry: {
            level: "error",
            text: "Failed to load resource: the server responded with a status of 404 (Not Found)",
            url: "http://127.0.0.1:8003/api/queue",
          },
        },
        "SID-1",
      );
      mock.pushEvent(
        "Runtime.exceptionThrown",
        { exceptionDetails: { text: "Uncaught", lineNumber: 42, exception: { description: "TypeError: Cannot read properties of null" } } },
        "SID-1",
      );
      await new Promise((r) => setTimeout(r, 40));

      const snapRealErr = await byName("browser_snapshot").run({}, ctx);
      assert(
        snapRealErr.output.includes("[DOM HEALTH] ISSUES DETECTED") &&
          snapRealErr.output.includes("/api/queue") &&
          snapRealErr.output.includes("TypeError") &&
          snapRealErr.meta?.domHealthOk === false,
        `regression: real /api/queue 404 and JS TypeError ARE still captured (preview=${snapRealErr.meta?.outputPreview})`,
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

  console.log(`\nrca-session88-pkg16b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
