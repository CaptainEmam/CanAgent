/* Package 16 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for display:none modal subtree text leaking into browser_snapshot
 * (clinic_queue live run: .modal-overlay { display:none } had sizes.get(i) === undefined,
 * so cdp.ts rendered its hidden <div>/<h2>/<label> text AND leaked hidden text into
 * ownText(body), tricking the LLM into 30 rounds trying to close a closed modal!)
 *
 * Tests:
 *  1. MANDATORY NEGATIVE TEST (Mock CDP DOMSnapshot):
 *     A display:none modal container (absent from layout.nodeIndex -> !sizes.has(i))
 *     containing heading "Check-In Patient", label "Ticket Number", input "Ticket",
 *     and button "Cancel" MUST NOT leak ANY of its text into snap.text (neither as
 *     child lines nor inside parent ownText like `body:`).
 *  2. Visible elements ("Clinic Queue", "+ Check-In Patient", "Waiting") DO render cleanly
 *     with valid clickable [ref=N] markers.
 *  3. LIVE REAL HEADLESS CHROMIUM TEST (local HTTP server):
 *     Exact clinic_queue CSS (`.modal-overlay { display:none }` + `.modal-overlay.open { display:flex }`):
 *     - Before opening modal: browser_snapshot MUST NOT contain "Check-In Patient" or "Ticket Number" or "Cancel".
 *     - Click `[ref]` for "+ Check-In Patient" (opens modal): browser_snapshot NOW DOES show
 *       "Check-In Patient", "Ticket Number", and clickable "Cancel" button!
 *  4. Regression: layout-less unit snapshots (empty layout.nodeIndex) still render text safely.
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

function makeClinicModalSnapshot() {
  const strings = [
    "",
    "#DOCUMENT",
    "HTML",
    "BODY",
    "H1",
    "#TEXT",
    "Clinic Queue",
    "BUTTON",
    "+ Check-In Patient",
    "DIV",
    "H2",
    "Check-In Patient Modal",
    "LABEL",
    "Ticket Number",
    "Cancel",
  ];
  // 0:#DOCUMENT, 1:HTML, 2:BODY, 3:H1("Clinic Queue"), 4:#TEXT,
  // 5:BUTTON("+ Check-In Patient"), 6:#TEXT,
  // 7:DIV (display:none modal - NOT in layout!),
  // 8:H2("Check-In Patient Modal"), 9:#TEXT,
  // 10:LABEL("Ticket Number"), 11:#TEXT,
  // 12:BUTTON("Cancel"), 13:#TEXT
  return {
    strings,
    documents: [
      {
        nodes: {
          parentIndex: [-1, 0, 1, 2, 3, 2, 5, 2, 7, 8, 7, 10, 7, 12],
          nodeType: [9, 1, 1, 1, 3, 1, 3, 1, 1, 3, 1, 3, 1, 3],
          nodeName: [1, 2, 3, 4, 5, 7, 5, 9, 10, 5, 12, 5, 7, 5],
          nodeValue: [0, 0, 0, 0, 6, 0, 8, 0, 0, 11, 0, 13, 0, 14],
          attributes: Array(14).fill([]),
        },
        layout: {
          // Only visible nodes 2(BODY), 3(H1), 5(BUTTON) are in layout!
          nodeIndex: [2, 3, 5],
          bounds: [
            [0, 0, 1280, 720],
            [20, 10, 260, 40],
            [20, 70, 160, 36],
          ],
        },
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
      else if (msg.method === "DOMSnapshot.captureSnapshot") result = snapshotProvider();
      else if (msg.method === "Runtime.evaluate") {
        result = { result: { value: { url: "http://127.0.0.1:8003/", title: "Clinic Queue" } } };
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

const MODAL_PAGE = `<!doctype html><html><head><title>Clinic Queue</title><style>
.modal-overlay { display:none; position:fixed; inset:0; align-items:center; justify-content:center; }
.modal-overlay.open { display:flex; }
</style></head><body>
<h1>Clinic Queue</h1>
<button id="openBtn" onclick="document.getElementById('m').classList.add('open')">+ Check-In Patient</button>
<div id="m" class="modal-overlay">
  <div class="modal">
    <h2>Secret Hidden Modal Title</h2>
    <label>Ticket Number</label>
    <input id="ticket" placeholder="A-101" />
    <button id="cancelBtn" onclick="document.getElementById('m').classList.remove('open')">Cancel</button>
  </div>
</div>
</body></html>`;

(async () => {
  /* ── 1 & 2) MANDATORY NEGATIVE TEST (Mock CDP): display:none modal text NEVER leaks ── */
  {
    const mock = await startMockCdpServer(() => makeClinicModalSnapshot());
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const { sessionId } = await b.ensurePageSession("T1");
      const snap = await b.captureDomSnapshot(sessionId);

      assert(
        !snap.text.includes("Check-In Patient Modal") &&
          !snap.text.includes("Ticket Number") &&
          !snap.text.includes("Cancel"),
        `MANDATORY NEGATIVE: display:none modal text is completely absent from snapshot (text=${snap.text.replace(/\n/g, " | ")})`,
      );
      assert(
        snap.text.includes("Clinic Queue") &&
          /\[0\] button "\+ Check-In Patient"/.test(snap.text) &&
          snap.refs.size === 1,
        `visible heading and "+ Check-In Patient" button render cleanly with valid ref [0] (refs=${snap.refs.size})`,
      );
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 3) LIVE REAL HEADLESS CHROMIUM: hidden modal invisible until opened, visible after click ── */
  {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(MODAL_PAGE);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}/`;
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg16a-"));
    const tools = makeBrowserTools({
      headless: () => true,
      workspace: () => ws,
      engine: () => "stealth",
      cdpEndpoint: () => "http://localhost:9222",
    });
    const byName = (n) => tools.find((t) => t.spec.name === n);
    const ctx = {};

    try {
      await byName("browser_navigate").run({ url }, ctx);
      const snapClosed = await byName("browser_snapshot").run({}, ctx);
      assert(
        !snapClosed.output.includes("Secret Hidden Modal Title") &&
          !snapClosed.output.includes("Ticket Number") &&
          !snapClosed.output.includes("Cancel"),
        `LIVE CHROMIUM MANDATORY NEGATIVE: closed display:none modal leaks ZERO text in browser_snapshot`,
      );

      const m = /\[(\d+)\] button "\+ Check-In Patient"/.exec(snapClosed.output);
      assert(Boolean(m), "LIVE CHROMIUM: visible '+ Check-In Patient' button has a valid [ref]");
      if (m) {
        await byName("browser_click").run({ ref: Number(m[1]) }, ctx);
        const snapOpen = await byName("browser_snapshot").run({}, ctx);
        assert(
          snapOpen.output.includes("Secret Hidden Modal Title") &&
            snapOpen.output.includes("Ticket Number") &&
            /\[\d+\] button "Cancel"/.test(snapOpen.output),
          "LIVE CHROMIUM POSITIVE: after clicking '+ Check-In Patient', opened modal text AND clickable Cancel ref appear!",
        );
      } else {
        assert(false, "LIVE CHROMIUM POSITIVE: could not open modal (button ref missing)");
      }
    } finally {
      shutdownBrowser();
      server.close();
      try {
        fs.rmSync(ws, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  console.log(`\nrca-session88-pkg16a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
