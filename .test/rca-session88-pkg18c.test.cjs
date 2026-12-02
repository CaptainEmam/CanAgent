/* Package 18 Phase C (TDD RED -> GREEN):
 * Deep RCA fix for `browser_type` appending onto pre-filled inputs
 * (BookVault v4 live run r51: `browser_type(ref="12", text="3")` on
 * `<input type="number" value="1">` produced `"13"` instead of `"3"`).
 *
 * Tests (running against real headless Chromium):
 *  1. MANDATORY NEGATIVE: `browser_type(ref, text="3")` on `<input type="number" value="1">`
 *     clears existing value first and produces `"3"` (NEVER `"13"`).
 *  2. POSITIVE: `browser_type(ref, text="New Title")` on pre-filled `<input type="text" value="Old Title">`
 *     replaces existing text cleanly (`"New Title"`, not `"Old TitleNew Title"`).
 *  3. POSITIVE (`append: true`): `browser_type(ref, text="3", append=true)` on
 *     `<input type="number" value="1">` preserves append behavior and produces `"13"`.
 *  4. REGRESSION: `browser_type` on an empty `<input type="text">` types `"The Great Gatsby"`.
 *  5. SPEC: `browser_type` tool spec documents the `append` parameter.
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
<head><meta charset="UTF-8"><title>Type Clear Test</title></head>
<body>
  <h1>BookVault Type Test</h1>
  <label for="copies">Copies</label>
  <input id="copies" type="number" value="1" />
  <label for="copiesAppend">Copies Append</label>
  <input id="copiesAppend" type="number" value="1" />
  <label for="title">Title</label>
  <input id="title" type="text" placeholder="Book title" />
  <label for="prefilled">Prefilled</label>
  <input id="prefilled" type="text" value="Old Title" />
  <button id="check" onclick="document.getElementById('out').textContent = 'copies=' + document.getElementById('copies').value + '|copiesAppend=' + document.getElementById('copiesAppend').value + '|title=' + document.getElementById('title').value + '|prefilled=' + document.getElementById('prefilled').value">Read Values</button>
  <div id="out">pending</div>
</body>
</html>`;

(async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(TEST_HTML);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg18c-"));

  const tools = makeBrowserTools({
    headless: () => true,
    workspace: () => ws,
    engine: () => "stealth",
    cdpEndpoint: () => "",
  });
  const byName = (n) => tools.find((t) => t.spec.name === n);
  const ctx = { requestApproval: async () => true };

  try {
    const typeSpec = byName("browser_type").spec;
    assert(
      typeof typeSpec.parameters.append === "string" && typeSpec.parameters.append.length > 0,
      `spec: browser_type exposes append parameter (${JSON.stringify(typeSpec.parameters.append)})`,
    );

    await byName("browser_navigate").run({ url }, ctx);
    const snap = await byName("browser_snapshot").run({}, ctx);
    const out = snap.output;

    // Extract refs in DOM order: 4 inputs (copies, copiesAppend, title, prefilled) + 1 button ("Read Values")
    const inputRefs = [...out.matchAll(/\[(\d+)\]\s+input\b/g)].map((m) => Number(m[1]));
    const btnMatch = /\[(\d+)\]\s+button\s+"Read Values"/.exec(out);
    const checkRef = btnMatch ? Number(btnMatch[1]) : -1;

    if (inputRefs.length < 4 || checkRef < 0) {
      throw new Error(`Expected 4 input refs + Read Values button in snapshot, got inputs=${JSON.stringify(inputRefs)} btn=${checkRef}\n${out}`);
    }
    const [copiesRef, copiesAppendRef, titleRef, prefilledRef] = inputRefs;

    // 1) Default behavior on pre-filled number input (value="1") -> type "3" => MUST be "3", NOT "13"!
    await byName("browser_type").run({ ref: copiesRef, text: "3" }, ctx);
    // 2) append=true on pre-filled number input (value="1") -> type "3" => MUST be "13"!
    await byName("browser_type").run({ ref: copiesAppendRef, text: "3", append: true }, ctx);
    // 3) Empty text input -> type "The Great Gatsby"
    await byName("browser_type").run({ ref: titleRef, text: "The Great Gatsby" }, ctx);
    // 4) Pre-filled text input (value="Old Title") -> type "New Title" => MUST be "New Title"!
    await byName("browser_type").run({ ref: prefilledRef, text: "New Title" }, ctx);

    await byName("browser_click").run({ ref: checkRef }, ctx);
    const snapAfter = await byName("browser_snapshot").run({}, ctx);
    const readoutMatch = /copies=[^|\n]*\|copiesAppend=[^|\n]*\|title=[^|\n]*\|prefilled=[^\n]*/.exec(snapAfter.output);
    const readout = readoutMatch ? readoutMatch[0] : snapAfter.output.slice(0, 300);

    assert(
      readout.includes("copies=3|") && !readout.includes("copies=13|"),
      `MANDATORY NEGATIVE: browser_type on <input type="number" value="1"> clears first -> "3", NOT "13" (readout=${readout})`,
    );
    assert(
      readout.includes("copiesAppend=13|"),
      `positive (append: true): browser_type(..., append=true) on <input type="number" value="1"> appends -> "13" (readout=${readout})`,
    );
    assert(
      readout.includes("title=The Great Gatsby|"),
      `regression: browser_type on empty text input produces "The Great Gatsby" (readout=${readout})`,
    );
    assert(
      readout.includes("prefilled=New Title") && !readout.includes("Old TitleNew Title"),
      `positive: browser_type on pre-filled text input replaces cleanly -> "New Title" (readout=${readout})`,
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

  console.log(`\nrca-session88-pkg18c.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  shutdownBrowser();
  process.exit(1);
});
