/* Package 20 Phase A (TDD RED -> GREEN):
 * Deep RCA fix for `browser_snapshot` not displaying live typed values on
 * `<input>` and `<textarea>` elements (ParcelDesk v6 live run r71..r95:
 * model typed "PKG-TEST-001" and "Test User" 6 times in a row because snapshot
 * only printed the static placeholder and hid the live DOM value).
 *
 * Tests (running against real headless Chromium):
 *  1. MANDATORY POSITIVE: `<input type="text">` shows live typed `value="PKG-TEST-001"`.
 *  2. MANDATORY POSITIVE: `<input type="number">` shows live typed `value="5"`.
 *  3. MANDATORY POSITIVE: `<textarea>` shows live typed `value="Leave at front desk"`.
 *  4. SECURITY NEGATIVE (F12): `<input type="password">` NEVER leaks typed value in snapshot.
 *  5. SECURITY NEGATIVE (F12): `<input name="api_token">` NEVER leaks secret token value in snapshot.
 */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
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

const TEST_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Input Value Snapshot Test</title></head>
<body>
  <h1>ParcelDesk Form</h1>
  <label for="tracking">Tracking Code</label>
  <input id="tracking" type="text" placeholder="e.g. PKG-001" />
  <label for="weight">Weight</label>
  <input id="weight" type="number" value="1" />
  <label for="notes">Notes</label>
  <textarea id="notes" placeholder="Delivery notes"></textarea>
  <label for="pwd">Password</label>
  <input id="pwd" type="password" name="password" placeholder="Password" />
  <label for="token">API Token</label>
  <input id="token" type="text" name="api_token" placeholder="API Token" />
</body>
</html>`;

(async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(TEST_HTML);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg20a-"));

  const tools = makeBrowserTools({
    headless: () => true,
    workspace: () => ws,
    engine: () => "stealth",
    cdpEndpoint: () => "",
  });
  const byName = (n) => tools.find((t) => t.spec.name === n);
  const ctx = { requestApproval: async () => true };

  try {
    await byName("browser_navigate").run({ url }, ctx);
    const snap1 = await byName("browser_snapshot").run({}, ctx);
    const out1 = snap1.output;

    const inputRefs = [...out1.matchAll(/\[(\d+)\]\s+input\b/g)].map((m) => Number(m[1]));
    const taMatch = /\[(\d+)\]\s+textarea\b/.exec(out1);
    const notesRef = taMatch ? Number(taMatch[1]) : -1;

    if (inputRefs.length < 4 || notesRef < 0) {
      throw new Error(`Expected 4 input refs + 1 textarea ref, got inputs=${JSON.stringify(inputRefs)} textarea=${notesRef}\n${out1}`);
    }
    const [trackingRef, weightRef, pwdRef, tokenRef] = inputRefs;

    await byName("browser_type").run({ ref: trackingRef, text: "PKG-TEST-001" }, ctx);
    await byName("browser_type").run({ ref: weightRef, text: "5" }, ctx);
    await byName("browser_type").run({ ref: notesRef, text: "Leave at front desk" }, ctx);
    await byName("browser_type").run({ ref: pwdRef, text: "SuperSecret123!" }, ctx);
    await byName("browser_type").run({ ref: tokenRef, text: "sk-live-secret-9999" }, ctx);

    const snap2 = await byName("browser_snapshot").run({}, ctx);
    const out2 = snap2.output;

    assert(
      out2.includes('value="PKG-TEST-001"'),
      `MANDATORY POSITIVE: browser_snapshot displays live <input type="text"> value="PKG-TEST-001" (out=${out2.slice(0, 420)})`,
    );
    assert(
      out2.includes('value="5"'),
      `MANDATORY POSITIVE: browser_snapshot displays live <input type="number"> value="5"`,
    );
    assert(
      out2.includes('value="Leave at front desk"'),
      `MANDATORY POSITIVE: browser_snapshot displays live <textarea> value="Leave at front desk"`,
    );
    assert(
      !out2.includes("SuperSecret123!"),
      `SECURITY NEGATIVE (F12): <input type="password"> NEVER leaks typed value in snapshot`,
    );
    assert(
      !out2.includes("sk-live-secret-9999"),
      `SECURITY NEGATIVE (F12): <input name="api_token"> NEVER leaks secret token in snapshot`,
    );
  } finally {
    shutdownBrowser();
    await new Promise((r) => server.close(r));
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg20a.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
