/* ROADMAP 0.1 — Shadow-git snapshot layer tests.
 * DoD: write → undo → byte-for-byte restore; excludes hold; no-op skip. */
const fsp = require("node:fs/promises");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {
  ensureSnapshotRepo, commitSnapshot, undoLastSnapshot, listSnapshots,
} = require("../dist/snapshot.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), "canagent-snap-"));
  // (a) baseline
  await fsp.writeFile(path.join(cwd, "app.py"), "x = 1\n", "utf8");
  const st = await ensureSnapshotRepo(cwd);
  assert(st.enabled === true, "snap: shadow repo initialized (" + (st.enabled ? st.repo : st.reason) + ")");
  assert(fs.existsSync(path.join(cwd, ".canagent", "snapshots.git", "HEAD")), "snap: bare repo lives INSIDE .canagent (user .git untouched)");
  assert(!fs.existsSync(path.join(cwd, ".git")), "snap: no .git created in the workspace");
  // EMPTY BASELINE is born with the repo — batch #1 on a CLEAN workspace has
  // something to undo TO (the live-round design flaw this replaced)
  const initial = await listSnapshots(cwd, 5);
  assert(initial.length === 1 && /baseline/.test(initial[0].subject), "snap: empty baseline commit exists at init");

  // (b) batch 1: agent writes a file → snapshot → byte-for-byte undo
  // (pre-batch state must be tracked: commit it, exactly like the agent's
  // post-batch flush leaves the workspace tracked for the NEXT batch)
  await fsp.writeFile(path.join(cwd, "app.py"), "x = 1\n", "utf8");
  await commitSnapshot(cwd, "canagent: batch — state A");
  await fsp.writeFile(path.join(cwd, "app.py"), "x = 2\n", "utf8");
  await fsp.writeFile(path.join(cwd, "new.py"), "y = 1\n", "utf8");
  const s1 = await commitSnapshot(cwd, "canagent: before write app.py");
  assert(typeof s1 === "string" && s1.includes("before write"), "snap: mutating batch committed (" + s1 + ")");
  const noUndo1 = await undoLastSnapshot(cwd); // undo batch 1 → back to baseline
  assert(noUndo1 === s1, "snap: undo removed exactly the batch commit");
  const restored = await fsp.readFile(path.join(cwd, "app.py"), "utf8");
  assert(restored === "x = 1\n", "snap: DoD — app.py restored BYTE-FOR-BYTE after undo");
  assert(!fs.existsSync(path.join(cwd, "new.py")), "snap: DoD — file created by the batch is GONE after undo");

  // (c) excludes: node_modules/__pycache__/.sessions never enter history
  await fsp.mkdir(path.join(cwd, "node_modules", "pkg"), { recursive: true });
  await fsp.writeFile(path.join(cwd, "node_modules", "pkg", "i.js"), "junk", "utf8");
  await fsp.mkdir(path.join(cwd, "__pycache__"), { recursive: true });
  await fsp.writeFile(path.join(cwd, "__pycache__", "app.cpython-312.pyc"), "junk", "utf8");
  await fsp.writeFile(path.join(cwd, "src2.py"), "z = 1\n", "utf8");
  const s2 = await commitSnapshot(cwd, "canagent: before write src2.py");
  assert(typeof s2 === "string", "snap: second batch committed");
  const tracked = await listSnapshots(cwd, 5);
  assert(tracked.length >= 2, "snap: history lists batches newest-first (" + tracked.length + ")");
  // verify junk paths were never tracked: re-commit state then inspect via undo contents
  const junkTracked = await new Promise((resolve) => {
    const { execFile } = require("node:child_process");
    execFile("git", ["--git-dir", path.join(cwd, ".canagent", "snapshots.git"), "--work-tree", cwd, "ls-files"], (e, out) => resolve(e ? [] : String(out).split("\n")));
  });
  assert(!junkTracked.some((f) => f.includes("node_modules") || f.includes("__pycache__")), "snap: excludes hold (no node_modules/__pycache__ tracked)");
  assert(junkTracked.some((f) => f === "src2.py"), "snap: real source IS tracked");

  // (d) no-op skip: same state again → no new snapshot
  const countBefore = (await listSnapshots(cwd, 50)).length;
  const s3 = await commitSnapshot(cwd, "canagent: no-op attempt");
  const countAfter = (await listSnapshots(cwd, 50)).length;
  assert(s3 === null && countBefore === countAfter, "snap: unchanged workspace skipped (no noise commits)");

  // (e) undo drains history down to the baseline → honest null (baseline sacred)
  await new Promise((r) => setTimeout(r, 50));
  const deepUndo = await (async () => { let n = 0; while (await undoLastSnapshot(cwd)) n++; return n; })();
  assert(deepUndo >= 2, "snap: repeated undo drains history to the baseline (" + deepUndo + " steps)");
  const lastUndo = await undoLastSnapshot(cwd);
  assert(lastUndo === null, "snap: undo at baseline returns null — baseline is sacred");

  console.log(fail === 0 ? `\nSNAPSHOT TESTS: ${pass} PASS / 0 FAIL` : `\nSNAPSHOT TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
