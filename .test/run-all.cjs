/* Test-suite runner: executes every .test/*.test.cjs against the built dist/,
 * prints a per-file + total summary, exits non-zero on any failure.
 * Usage: npm test  (build first: canagent.cmd build) */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HERE = __dirname;
if (!fs.existsSync(path.join(HERE, "..", "dist", "main.js"))) {
  console.error("dist/ missing — run the build first (canagent.cmd build).");
  process.exit(2);
}
const files = fs.readdirSync(HERE)
  .filter((f) => f.endsWith(".test.cjs"))
  // computer-live needs an IDLE real desktop (it moves the actual mouse) —
  // run it on demand: node .test/computer-live.test.cjs
  .filter((f) => f !== "computer-live.test.cjs")
  .sort();
if (process.argv.includes("--only")) {
  const only = process.argv[process.argv.indexOf("--only") + 1];
  files.length = 0;
  files.push(...fs.readdirSync(HERE).filter((f) => f === only));
}
const node = process.execPath;
let passed = 0, failed = 0, crashed = 0;
const failures = [];
const t0 = Date.now();
for (const f of files) {
  const r = spawnSync(node, [path.join(HERE, f)], { encoding: "utf8", timeout: 180_000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const p = (out.match(/^PASS /gm) || []).length;
  const fl = (out.match(/^FAIL /gm) || []).length;
  if (r.status === 0 && fl === 0) {
    passed++;
    console.log(`OK    ${f}  (${p} assertions)`);
  } else if (r.status !== 0) {
    crashed++;
    failures.push({ f, detail: out.slice(-1200) });
    console.log(`CRASH ${f}  exit=${r.status}  (${p} pass / ${fl} fail)`);
  } else {
    failed++;
    failures.push({ f, detail: out.slice(-1200) });
    console.log(`BAD   ${f}  (${p} pass / ${fl} fail)`);
  }
}
const dt = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\n== SUITE: ${passed}/${files.length} files OK, ${failed} failing, ${crashed} crashed — ${dt}s ==`);
if (failures.length && !process.argv.includes("--quiet")) {
  for (const x of failures) {
    console.log(`\n----- ${x.f} (tail) -----`);
    console.log(x.detail);
  }
}
process.exit(failed + crashed > 0 ? 1 : 0);
