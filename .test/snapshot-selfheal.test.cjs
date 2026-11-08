/* Snapshot SELF-HEAL (live 07/11): the shadow repo vanished mid-session while
 * the cached verdict still said enabled → every batch spammed
 * "fatal: not a git repository". After the fix: the next commit re-inits the
 * repo instead, and 3 consecutive failures disable the layer (spam guard). */
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { ensureSnapshotRepo, commitSnapshot } = require("../dist/snapshot.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), "canagent-snapheal-"));

  // (a) healthy layer: first commit succeeds
  await fsp.writeFile(path.join(cwd, "a.txt"), "one", "utf8");
  await ensureSnapshotRepo(cwd);
  const c1 = await commitSnapshot(cwd, "batch 1");
  assert(!!c1, "healthy repo: commit succeeds");

  // (b) the repo is DELETED mid-session (the live incident)
  await fsp.rm(path.join(cwd, ".canagent", "snapshots.git"), { recursive: true, force: true });
  await fsp.writeFile(path.join(cwd, "a.txt"), "two", "utf8");
  const c2 = await commitSnapshot(cwd, "batch 2");
  assert(!!c2, "deleted repo: next commit SELF-HEALS (re-inits) instead of failing");
  assert(typeof c2 === "string" && c2.includes("batch 2"), "self-healed commit carries the batch label");

  // (c) spam guard: 3 consecutive failures disable the layer quietly
  //     (persistently broken repo: the object store is gone but HEAD exists,
  //     so the self-heal probe passes and every add/commit errors out)
  await fsp.rm(path.join(cwd, ".canagent", "snapshots.git", "objects"), { recursive: true, force: true });
  let errs = 0;
  const origErr = console.error;
  console.error = () => { errs++; };
  await commitSnapshot(cwd, "x1");
  await commitSnapshot(cwd, "x2");
  await commitSnapshot(cwd, "x3");
  console.error = origErr;
  const st = await ensureSnapshotRepo(cwd);
  assert(!st.enabled && st.reason.includes("3 consecutive"), "3 consecutive failures → layer disabled with honest reason");
  assert(errs === 3, `two per-failure lines + one disable line (got ${errs})`);
  await commitSnapshot(cwd, "x4");
  assert(errs === 3, "disabled layer: 4th commit is SILENT (no more spam)");

  console.log(`\n== snapshot-selfheal: ${pass} passed, ${fail} failed ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(2); });
