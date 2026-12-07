/* Workspace metadata hiding (Windows +H attribute & local .git/info/exclude).
 * Verifies:
 *   1. ensureHiddenDirSync / ensureHiddenDir mark .canagent & .sessions Hidden (+H) on Windows.
 *   2. Nested dirs (e.g. .sessions/.telemetry, .canagent/screenshots) hide their managed root too.
 *   3. Recreating a deleted .canagent dir in the same process re-applies +H (no stale cache).
 *   4. Inside a real git repo, .canagent/ and .sessions/ are added to .git/info/exclude once
 *      (idempotent, never touches .gitignore) so `git status --porcelain` stays completely clean.
 *   5. Real SessionStore + Snapshot + Telemetry flows create hidden dirs automatically. */
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { ensureHiddenDirSync, ensureHiddenDir } = require("../dist/util/hiddenDir.js");
const { SessionStore } = require("../dist/sessionStore.js");
const { createTurnRecorder } = require("../dist/server/telemetry.js");
const { ensureSnapshotRepo } = require("../dist/snapshot.js");

let pass = 0;
let fail = 0;
function check(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
}

function isHiddenWin(targetPath) {
  if (process.platform !== "win32") return true;
  const out = execFileSync("attrib.exe", [targetPath], { encoding: "utf8", windowsHide: true });
  // attrib output puts flags (A/S/H/R) in the leading columns before the drive letter/path
  const flags = out.slice(0, Math.max(0, out.toLowerCase().indexOf(targetPath.toLowerCase())));
  return flags.includes("H");
}

(async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-hidden-"));
  try {
    // 1. Direct & nested creation
    const canDir = path.join(ws, ".canagent");
    const shotsDir = path.join(canDir, "screenshots");
    ensureHiddenDirSync(shotsDir);
    check(fs.existsSync(shotsDir), "ensureHiddenDirSync creates nested .canagent/screenshots");
    check(isHiddenWin(canDir), "Windows: .canagent receives Hidden (+H) attribute");

    const sessDir = path.join(ws, ".sessions");
    const telDir = path.join(sessDir, ".telemetry");
    await ensureHiddenDir(telDir);
    check(fs.existsSync(telDir), "ensureHiddenDir creates nested .sessions/.telemetry");
    check(isHiddenWin(sessDir), "Windows: .sessions receives Hidden (+H) attribute");
    check(isHiddenWin(telDir), "Windows: nested dot-dir .sessions/.telemetry receives Hidden (+H) attribute");

    // 2. Delete & recreate in same process — must re-apply +H
    fs.rmSync(canDir, { recursive: true, force: true });
    ensureHiddenDirSync(canDir);
    check(isHiddenWin(canDir), "Windows: recreated .canagent re-applies Hidden (+H) (no stale cache)");

    // 3. Real git repo: .git/info/exclude populated idempotently, .gitignore untouched, git status clean
    const gitWs = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-hidden-git-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: gitWs, windowsHide: true });
      const store = new SessionStore(gitWs);
      await store.persist("session-test.json", JSON.stringify([{ role: "user", content: "hi" }]));
      const rec = createTurnRecorder(gitWs, "test task");
      rec.endTurn("session-test.json");
      await ensureSnapshotRepo(gitWs);

      const gCan = path.join(gitWs, ".canagent");
      const gSess = path.join(gitWs, ".sessions");
      check(fs.existsSync(gCan) && isHiddenWin(gCan), "snapshot flow creates hidden .canagent");
      check(fs.existsSync(gSess) && isHiddenWin(gSess), "session + telemetry flow creates hidden .sessions");

      const excludePath = path.join(gitWs, ".git", "info", "exclude");
      const exText1 = fs.readFileSync(excludePath, "utf8");
      check(exText1.includes(".canagent/"), ".git/info/exclude contains .canagent/");
      check(exText1.includes(".sessions/"), ".git/info/exclude contains .sessions/");
      check(!fs.existsSync(path.join(gitWs, ".gitignore")), "user .gitignore is NEVER created or modified");

      // Idempotency check
      ensureHiddenDirSync(gCan);
      ensureHiddenDirSync(gSess);
      const exText2 = fs.readFileSync(excludePath, "utf8");
      check(exText2 === exText1, ".git/info/exclude update is 100% idempotent");

      const status = execFileSync("git", ["status", "--porcelain"], {
        cwd: gitWs,
        encoding: "utf8",
        windowsHide: true,
      }).trim();
      check(status === "", `git status stays clean with .canagent & .sessions present (got: ${JSON.stringify(status)})`);
    } finally {
      fs.rmSync(gitWs, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nhidden-dir.test: ${pass} passed, ${fail} failed`);
  assert.strictEqual(fail, 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
