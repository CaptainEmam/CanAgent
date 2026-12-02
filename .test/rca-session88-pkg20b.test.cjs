/* Package 20 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for sticky `dialogs`, `consoleErrors`, and `networkErrors`
 * poisoning every subsequent `browser_snapshot` (ParcelDesk v6 live run
 * r64..r95: a single deliberate 409 Conflict + alert("Error: Duplicate tracking_code")
 * repeated across 10 consecutive snapshots and trapped the agent for 32 rounds).
 *
 * Tests:
 *  1. MANDATORY NEGATIVE (dialogs): `browser_snapshot` #1 reports `alert`,
 *     `browser_snapshot` #2 does NOT repeat the old `alert` (`[DOM HEALTH] OK`).
 *  2. MANDATORY NEGATIVE (consoleErrors): `browser_snapshot` #1 reports JS `TypeError`,
 *     `browser_snapshot` #2 is clean (`[DOM HEALTH] OK`), and a NEW `ReferenceError`
 *     before `browser_snapshot` #3 IS captured immediately.
 *  3. MANDATORY NEGATIVE (networkErrors): `browser_snapshot` #1 reports `409 Conflict`,
 *     `browser_snapshot` #2 does NOT repeat the old `409 Conflict` (`[DOM HEALTH] OK`).
 *  4. REGRESSION: Direct `getConsoleErrors` / `getNetworkErrors` / `getDialogs` remain
 *     pure non-destructive readers (preserving pkg15b reload() contract).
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
    strings: ["", "#DOCUMENT", "HTML", "BODY", "H1", "#TEXT", "ParcelDesk"],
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
      res.end(JSON.stringify([{ id: "T1", type: "page", title: "ParcelDesk", url: "http://127.0.0.1:8007/" }]));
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
          result = { result: { value: { url: "http://127.0.0.1:8007/", title: "ParcelDesk" } } };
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
  const mock = await startMockCdpServer();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg20b-"));
  const tools = makeBrowserTools({
    headless: () => true,
    workspace: () => ws,
    engine: () => "cdp",
    cdpEndpoint: () => mock.endpoint,
  });
  const byName = (n) => tools.find((t) => t.spec.name === n);
  const ctx = { requestApproval: async () => true };

  try {
    // Prime session
    await byName("browser_snapshot").run({}, ctx);

    /* ── 1) MANDATORY NEGATIVE (dialogs): reported once on snap #1, drained on snap #2 ── */
    {
      mock.pushEvent(
        "Page.javascriptDialogOpening",
        { type: "alert", message: "Error: Duplicate tracking_code" },
        "SID-1",
      );
      await new Promise((r) => setTimeout(r, 40));

      const s1 = await byName("browser_snapshot").run({}, ctx);
      assert(
        s1.output.includes("Duplicate tracking_code"),
        `dialogs #1: browser_snapshot reports alert once when it occurs (preview=${s1.meta?.outputPreview})`,
      );

      const s2 = await byName("browser_snapshot").run({}, ctx);
      assert(
        !s2.output.includes("Duplicate tracking_code") && s2.output.includes("[DOM HEALTH] OK") && s2.meta?.domHealthOk === true,
        `MANDATORY NEGATIVE (dialogs): next browser_snapshot does NOT repeat old alert (preview=${s2.meta?.outputPreview})`,
      );
    }

    /* ── 2) MANDATORY NEGATIVE (consoleErrors): reported once, drained on snap #2, NEW error caught on snap #3 ── */
    {
      mock.pushEvent(
        "Runtime.exceptionThrown",
        { exceptionDetails: { text: "Uncaught", lineNumber: 12, exception: { description: "TypeError: Cannot read properties of null" } } },
        "SID-1",
      );
      await new Promise((r) => setTimeout(r, 40));

      const s1 = await byName("browser_snapshot").run({}, ctx);
      assert(
        s1.output.includes("TypeError: Cannot read properties of null") && s1.meta?.domHealthOk === false,
        `consoleErrors #1: browser_snapshot reports JS TypeError once (preview=${s1.meta?.outputPreview})`,
      );

      const s2 = await byName("browser_snapshot").run({}, ctx);
      assert(
        !s2.output.includes("TypeError") && s2.output.includes("[DOM HEALTH] OK") && s2.meta?.domHealthOk === true,
        `MANDATORY NEGATIVE (consoleErrors): next browser_snapshot clears old JS error (preview=${s2.meta?.outputPreview})`,
      );

      // New real error MUST still be captured!
      mock.pushEvent(
        "Runtime.exceptionThrown",
        { exceptionDetails: { text: "Uncaught", lineNumber: 25, exception: { description: "ReferenceError: parcelMap is not defined" } } },
        "SID-1",
      );
      await new Promise((r) => setTimeout(r, 40));

      const s3 = await byName("browser_snapshot").run({}, ctx);
      assert(
        s3.output.includes("ReferenceError: parcelMap is not defined") && s3.meta?.domHealthOk === false,
        `regression (new error): fresh ReferenceError IS captured on subsequent snapshot (preview=${s3.meta?.outputPreview})`,
      );
    }

    /* ── 3) MANDATORY NEGATIVE (networkErrors): 409 Conflict reported once, drained on snap #2 ── */
    {
      mock.pushEvent(
        "Network.responseReceived",
        { response: { status: 409, statusText: "Conflict", url: "http://127.0.0.1:8007/api/parcels" } },
        "SID-1",
      );
      mock.pushEvent(
        "Log.entryAdded",
        {
          entry: {
            level: "error",
            text: "Failed to load resource: the server responded with a status of 409 (Conflict)",
            url: "http://127.0.0.1:8007/api/parcels",
          },
        },
        "SID-1",
      );
      await new Promise((r) => setTimeout(r, 40));

      const s1 = await byName("browser_snapshot").run({}, ctx);
      assert(
        s1.output.includes("409") && s1.meta?.domHealthOk === false,
        `networkErrors #1: browser_snapshot reports 409 Conflict once (preview=${s1.meta?.outputPreview})`,
      );

      const s2 = await byName("browser_snapshot").run({}, ctx);
      assert(
        !s2.output.includes("409") && s2.output.includes("[DOM HEALTH] OK") && s2.meta?.domHealthOk === true,
        `MANDATORY NEGATIVE (networkErrors): next browser_snapshot clears old 409 Conflict (preview=${s2.meta?.outputPreview})`,
      );
    }

    /* ── 4) REGRESSION: direct CdpBrowser getters stay pure non-destructive ── */
    {
      const b = await CdpBrowser.connectOverHttp(mock.endpoint);
      try {
        const { sessionId } = await b.ensurePageSession("T1");
        mock.pushEvent("Network.responseReceived", { response: { status: 500, statusText: "Err", url: "http://127.0.0.1:8007/x" } }, sessionId);
        await new Promise((r) => setTimeout(r, 30));
        const first = b.getNetworkErrors(sessionId);
        const second = b.getNetworkErrors(sessionId);
        assert(
          first.length === 1 && second.length === 1,
          `regression: direct getNetworkErrors() stays pure/non-destructive (first=${first.length}, second=${second.length})`,
        );
      } finally {
        b.kill();
      }
    }
  } finally {
    shutdownBrowser();
    await mock.close();
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg20b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
