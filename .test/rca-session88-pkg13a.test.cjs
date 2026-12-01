/* Package 13 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for CDP stale session bug (`18:58:05`: "CDP Session with given id not found.")
 *
 * Tests against a minimal local mock CDP HTTP + WebSocket server (pure Node stdlib):
 *  1. Target.detachedFromTarget proactively purges cached sessionId so next ensurePageSession re-attaches.
 *  2. Target.targetDestroyed proactively purges cached sessionId so next ensurePageSession re-attaches.
 *  3. One-shot self-heal: browser_snapshot recovers transparently from "Session with given id not found."
 *     by invalidating the dead session, re-attaching once, and succeeding on the fresh sessionId.
 *  4. Mandatory Condition 1A (No Infinite Loop): if re-attach itself fails, stops immediately with a clear error.
 *  5. Mandatory Condition 1B (No Infinite Loop): if the single retried call also fails with stale session,
 *     stops immediately after exactly 1 retry (attachCount === 2, callCount === 2).
 *  6. Non-stale errors are NOT retried (no unnecessary re-attach).
 *  7. Regression: healthy cached session is reused without redundant Target.attachToTarget calls.
 */
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const cdpMod = require("../dist/plugins/browser/cdp.js");
const { CdpBrowser } = cdpMod;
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

/* Minimal RFC6455 text-frame codec (zero dependencies, local test only) */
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

function makeMinimalDomSnapshot() {
  const strings = ["", "#DOCUMENT", "HTML", "BODY", "H1", "#TEXT", "Team Tracker Ready"];
  return {
    strings,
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
          nodeIndex: [3],
          bounds: [[10, 10, 200, 40]],
        },
      },
    ],
  };
}

/** Local mock CDP server with programmable method responder and event pusher */
async function startMockCdpServer(onCommand) {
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
      res.end(JSON.stringify([{ id: "TARGET-1", type: "page", title: "Team Tracker", url: "http://127.0.0.1:8001/" }]));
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
      const reply = onCommand(msg);
      if (reply && reply.error) {
        socket.write(encodeWsText(JSON.stringify({ id: msg.id, error: reply.error })));
      } else {
        socket.write(encodeWsText(JSON.stringify({ id: msg.id, result: (reply && reply.result) || {} })));
      }
    });
    socket.on("data", decode);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    pushEvent(method, params, sessionId) {
      const payload = JSON.stringify(sessionId ? { method, params, sessionId } : { method, params });
      const frame = encodeWsText(payload);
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
  /* ── 1) Target.detachedFromTarget proactively purges cached session ── */
  {
    let attachCount = 0;
    const mock = await startMockCdpServer((msg) => {
      if (msg.method === "Target.attachToTarget") {
        attachCount++;
        return { result: { sessionId: `SID-${attachCount}` } };
      }
      return { result: {} };
    });
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const s1 = await b.ensurePageSession("TARGET-1");
      assert(s1.sessionId === "SID-1" && attachCount === 1, "initial attach creates SID-1");

      // Regression: healthy session is cached & reused
      const s1Again = await b.ensurePageSession("TARGET-1");
      assert(s1Again.sessionId === "SID-1" && attachCount === 1, "healthy cached session reused without redundant attach");

      // Chromium detaches the session (e.g. renderer swap on navigation)
      mock.pushEvent("Target.detachedFromTarget", { sessionId: "SID-1", targetId: "TARGET-1" });
      await new Promise((r) => setTimeout(r, 40));

      const s2 = await b.ensurePageSession("TARGET-1");
      assert(
        s2.sessionId === "SID-2" && attachCount === 2,
        `Target.detachedFromTarget purges cache and re-attaches fresh SID-2 (got ${s2.sessionId}, attaches=${attachCount})`,
      );
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 2) Target.targetDestroyed proactively purges cached session ── */
  {
    let attachCount = 0;
    const mock = await startMockCdpServer((msg) => {
      if (msg.method === "Target.attachToTarget") {
        attachCount++;
        return { result: { sessionId: `DESTROY-SID-${attachCount}` } };
      }
      return { result: {} };
    });
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const s1 = await b.ensurePageSession("TARGET-1");
      assert(s1.sessionId === "DESTROY-SID-1", "initial attach creates DESTROY-SID-1");
      mock.pushEvent("Target.targetDestroyed", { targetId: "TARGET-1" });
      await new Promise((r) => setTimeout(r, 40));

      const s2 = await b.ensurePageSession("TARGET-1");
      assert(
        s2.sessionId === "DESTROY-SID-2" && attachCount === 2,
        `Target.targetDestroyed purges cache and re-attaches fresh session (got ${s2.sessionId}, attaches=${attachCount})`,
      );
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 3) One-Shot Self-Heal: browser_snapshot recovers from stale session error ── */
  {
    let attachCount = 0;
    let snapshotCalls = 0;
    const mock = await startMockCdpServer((msg) => {
      if (msg.method === "Target.attachToTarget") {
        attachCount++;
        return { result: { sessionId: `HEAL-SID-${attachCount}` } };
      }
      if (msg.method === "DOMSnapshot.captureSnapshot") {
        snapshotCalls++;
        if (msg.sessionId === "HEAL-SID-1") {
          return { error: { code: -32001, message: "Session with given id not found." } };
        }
        return { result: makeMinimalDomSnapshot() };
      }
      if (msg.method === "Runtime.evaluate") {
        if (msg.sessionId === "HEAL-SID-1") {
          return { error: { code: -32001, message: "Session with given id not found." } };
        }
        const expr = String(msg.params?.expression ?? "");
        if (expr.includes("location.href")) {
          return { result: { result: { value: { url: "http://127.0.0.1:8001/", title: "Team Tracker" } } } };
        }
        return {
          result: {
            result: {
              value: {
                bodyTextLen: 42,
                totalImgs: 0,
                visibleImgs: 0,
                brokenImgs: [],
                hiddenImgs: 0,
                overflowPx: 0,
              },
            },
          },
        };
      }
      return { result: {} };
    });

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg13a-"));
    const tools = makeBrowserTools({
      headless: () => true,
      workspace: () => ws,
      engine: () => "cdp",
      cdpEndpoint: () => mock.endpoint,
    });
    const byName = (n) => tools.find((t) => t.spec.name === n);
    const ctx = { requestApproval: async () => true };

    try {
      let out = "";
      let errMsg = "";
      try {
        const res = await byName("browser_snapshot").run({}, ctx);
        out = res.output;
      } catch (e) {
        errMsg = e instanceof Error ? e.message : String(e);
      }
      assert(
        !errMsg && out.includes("Team Tracker") && attachCount === 2 && snapshotCalls === 2,
        `browser_snapshot self-heals on stale session and succeeds on fresh SID-2 (attaches=${attachCount}, snaps=${snapshotCalls}, err=${errMsg || "none"})`,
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

  /* ── 4) MANDATORY CONDITION 1A: No infinite loop when re-attach itself fails ── */
  {
    let attachCount = 0;
    let opCalls = 0;
    const mock = await startMockCdpServer((msg) => {
      if (msg.method === "Target.attachToTarget") {
        attachCount++;
        if (attachCount === 1) return { result: { sessionId: "LOOP-A-1" } };
        return { error: { code: -32000, message: "No target with given id found" } };
      }
      return { result: {} };
    });
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      const hasHelper = typeof b.withSessionRetry === "function";
      assert(hasHelper, "CdpBrowser exposes withSessionRetry() for bounded one-shot self-heal");
      if (hasHelper) {
        let caught = "";
        try {
          await b.withSessionRetry("TARGET-1", async () => {
            opCalls++;
            throw new Error("CDP Session with given id not found.");
          });
        } catch (e) {
          caught = e instanceof Error ? e.message : String(e);
        }
        assert(
          attachCount === 2 && opCalls === 1 && /re-attach|detached|No target/i.test(caught),
          `re-attach failure stops immediately without looping (attaches=${attachCount}, ops=${opCalls}, err=${caught.slice(0, 90)})`,
        );
      } else {
        assert(false, "re-attach failure stops immediately without looping (withSessionRetry missing)");
      }
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 5) MANDATORY CONDITION 1B: No infinite loop when retried call ALSO fails with stale session ── */
  {
    let attachCount = 0;
    let opCalls = 0;
    const mock = await startMockCdpServer((msg) => {
      if (msg.method === "Target.attachToTarget") {
        attachCount++;
        return { result: { sessionId: `LOOP-B-${attachCount}` } };
      }
      return { result: {} };
    });
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      if (typeof b.withSessionRetry === "function") {
        let caught = "";
        try {
          await b.withSessionRetry("TARGET-1", async () => {
            opCalls++;
            throw new Error("CDP Session with given id not found.");
          });
        } catch (e) {
          caught = e instanceof Error ? e.message : String(e);
        }
        assert(
          attachCount === 2 && opCalls === 2 && /Session with given id not found/i.test(caught),
          `persistent stale session stops after strictly 1 retry — no infinite loop (attaches=${attachCount}, ops=${opCalls})`,
        );
      } else {
        assert(false, "persistent stale session stops after strictly 1 retry (withSessionRetry missing)");
      }
    } finally {
      b.kill();
      await mock.close();
    }
  }

  /* ── 6) Non-stale errors are NOT retried ── */
  {
    let attachCount = 0;
    let opCalls = 0;
    const mock = await startMockCdpServer((msg) => {
      if (msg.method === "Target.attachToTarget") {
        attachCount++;
        return { result: { sessionId: `NONSTALE-${attachCount}` } };
      }
      return { result: {} };
    });
    const b = await CdpBrowser.connectOverHttp(mock.endpoint);
    try {
      if (typeof b.withSessionRetry === "function") {
        let caught = "";
        try {
          await b.withSessionRetry("TARGET-1", async () => {
            opCalls++;
            throw new Error("net::ERR_CONNECTION_REFUSED");
          });
        } catch (e) {
          caught = e instanceof Error ? e.message : String(e);
        }
        assert(
          attachCount === 1 && opCalls === 1 && /ERR_CONNECTION_REFUSED/.test(caught),
          `non-stale error is NOT retried and does not re-attach (attaches=${attachCount}, ops=${opCalls})`,
        );
      } else {
        assert(false, "non-stale error is NOT retried (withSessionRetry missing)");
      }
    } finally {
      b.kill();
      await mock.close();
    }
  }

  console.log(`\nrca-session88-pkg13a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
