/* B4 — snapshot verdict ledger (SAFE bisection): pure merge/verdict logic +
 * IO roundtrip + a REAL read-only diff between two commits in a temp
 * shadow-git repo (same pattern as snapshot.test.cjs). */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { mergeEntry, markLastVerdict, findLastGreen, loadLedger, recordSnapshot, markVerdict } = require("../dist/snapledger.js");
const { ensureSnapshotRepo, commitSnapshot, lastSnapshotHash, diffSnapshots } = require("../dist/snapshot.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  // (a) pure merge — append by index, bounded
  let l = mergeEntry(null, { n: 1, hash: "h1", subject: "s1", files: ["a.py"], verdict: null, ts: 1 });
  l = mergeEntry(l, { n: 2, hash: "h2", subject: "s2", files: ["b.py"], verdict: null, ts: 2 });
  l = mergeEntry(l, { n: 1, hash: "h1b", subject: "s1b", files: ["a.py"], verdict: null, ts: 3 }); // replace, not duplicate
  assert(l.length === 2 && l[0].hash === "h1b" && l[1].n === 2, "ledger: merge replaces by batch index, keeps order");

  // (b) verdict marking hits the NEWEST entry only
  const marked = markLastVerdict(l, "green");
  assert(marked[1].verdict === "green" && marked[0].verdict === null, "ledger: verdict marks the newest batch");
  assert(l[1].verdict === null, "ledger: markLastVerdict is non-mutating");

  // (c) findLastGreen — newest green wins, none → null
  let l2 = markLastVerdict(l, "green"); // batch 2 verified green
  l2 = mergeEntry(l2, { n: 3, hash: "h3", subject: "s3", files: ["c.py"], verdict: null, ts: 4 }); // a newer batch lands
  l2 = markLastVerdict(l2, "red"); // ...and its verification is red
  assert(findLastGreen(l2)?.n === 2, "ledger: findLastGreen skips the red tail (bisection base)");
  assert(findLastGreen([{ n: 1, hash: "h", subject: "s", files: [], verdict: "red", ts: 1 }]) === null, "ledger: no green → null");

  // (d) IO roundtrip in a temp workspace
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-ledger-"));
  recordSnapshot(cwd, "aaa", "canagent: batch — write x.py", ["x.py"]);
  recordSnapshot(cwd, "bbb", "canagent: batch — edit y.py", ["y.py"]);
  markVerdict(cwd, "green");
  const loaded = loadLedger(cwd);
  assert(loaded.length === 2 && loaded[1].verdict === "green" && loaded[1].hash === "bbb", "ledger: IO roundtrip preserves entries + verdict");
  assert(fs.existsSync(path.join(cwd, ".canagent", "snapshots.ledger.json")), "ledger: sidecar lives in .canagent/");

  // (e) REAL shadow-git repo: commit → hash → read-only diff between batches
  const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-snapdiff-"));
  await ensureSnapshotRepo(cwd2);
  fs.writeFileSync(path.join(cwd2, "app.py"), "x = 1\n", "utf8");
  const s1 = await commitSnapshot(cwd2, "canagent: batch — state A");
  const h1 = await lastSnapshotHash(cwd2);
  fs.writeFileSync(path.join(cwd2, "app.py"), "x = 2\nBROKEN = undefined_thing\n", "utf8");
  const s2 = await commitSnapshot(cwd2, "canagent: batch — state B (red)");
  const h2 = await lastSnapshotHash(cwd2);
  assert(s1 && s2 && h1 && h2 && h1 !== h2, "snapdiff: two batches committed with distinct hashes");
  const diff = await diffSnapshots(cwd2, h1, h2);
  assert(diff !== null && diff.includes("BROKEN") && diff.includes("-x = 1") && diff.includes("+x = 2"), "snapdiff: read-only diff shows the exact green→red change");
  assert(!fs.existsSync(path.join(cwd2, ".git")), "snapdiff: user .git untouched (shadow only)");

  console.log(`\nsnapledger: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
