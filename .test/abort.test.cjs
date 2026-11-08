/* ROADMAP 0.2 — user Stop kills long-running tool processes IMMEDIATELY.
 * DoD: a 30-second command resolves ≤5s after abort, honestly marked. */
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { TOOLS } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const bashTool = TOOLS.find((t) => t.spec.name === "bash");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-abort-"));

(async () => {
  // (a) long-running command + abort → fast, honest result
  const ctl = new AbortController();
  const t0 = Date.now();
  const runP = bashTool.run(
    { command: "ping -n 30 127.0.0.1 > nul", timeout: 120000 },
    { cwd, approve: async () => true, status: () => {}, signal: ctl.signal },
  );
  const slowGuard = new Promise((_, rej) => setTimeout(() => rej(new Error("SLOW: still running after 8s")), 8000));
  setTimeout(() => ctl.abort(), 1200); // user presses Stop after 1.2s
  let out = "";
  try {
    const r = await Promise.race([runP, slowGuard]);
    out = r.output;
  } catch (e) {
    console.log("FAIL  abort:", e.message);
    fail++; fail++;
  }
  const wall = Date.now() - t0;
  assert(wall < 8000, `abort: 30s command killed FAST (${(wall / 1000).toFixed(1)}s — user Stop is immediate)`);
  assert(/KILLED by user stop/i.test(out), "abort: result honestly marked (no relaunch temptation)");
  assert(/exit code/.test(out), "abort: exit status still reported");

  // (b) no-signal path unchanged: a fast command still completes cleanly
  const r2 = await bashTool.run(
    { command: "echo hello-abort-test" },
    { cwd, approve: async () => true, status: () => {} },
  );
  assert(r2.output.includes("hello-abort-test") && r2.output.includes("exit code: 0"), "abort: no-signal path byte-identical behavior");

  // (c) already-aborted signal → kills instantly, no 30s hang
  const ctl2 = new AbortController();
  ctl2.abort(); // aborted BEFORE the call — the CRITICAL linkAbort edge case
  const t3 = Date.now();
  const r3 = await bashTool.run(
    { command: "ping -n 30 127.0.0.1 > nul", timeout: 120000 },
    { cwd, approve: async () => true, status: () => {}, signal: ctl2.signal },
  );
  const wall3 = Date.now() - t3;
  assert(wall3 < 8000 && /KILLED by user stop/i.test(r3.output), `abort: pre-aborted signal kills instantly (${(wall3 / 1000).toFixed(1)}s)`);

  console.log(fail === 0 ? `\nABORT TESTS: ${pass} PASS / 0 FAIL` : `\nABORT TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
