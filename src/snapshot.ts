/* ── SHADOW-GIT SNAPSHOT LAYER (ROADMAP 0.1 — the single biggest safety win)
 *
 *  Every write/edit batch is committed to an ISOLATED bare repo at
 *  `<workspace>/.canagent/snapshots.git` (work-tree = the workspace). The
 *  user's own `.git` is NEVER touched, snapshots survive outside it, and any
 *  batch is revertible with one undo. This replaces the behavioral locks
 *  (file-lock / phantom-polish / NO-OP) as the PRIMARY safety net: those
 *  guards stay, but data loss becomes structurally impossible.
 *
 *  Design constraints (AUDIT_2026-10-31 P0-1):
 *  - local identity: user.name/email are set INSIDE the shadow repo — zero
 *    dependence on the machine's global git config;
 *  - dependencies/caches/agent-state are excluded (node_modules, __pycache__,
 *    .sessions, .canagent itself) so commits stay fast;
 *  - `git` missing from PATH → the whole layer degrades gracefully (one warn)
 *    and the agent keeps working snapshot-free;
 *  - no-op commits are skipped (nothing changed → no snapshot noise). ── */
import { execFile } from "node:child_process";
import path from "node:path";
import fsp from "node:fs/promises";
import fs from "node:fs";

const SNAPSHOT_DIR = ".canagent";
const REPO_DIR = "snapshots.git";
const BASELINE_MSG = "canagent: workspace baseline";

/** Standard excludes — dependencies and churn, never the user's source. */
const EXCLUDES = [
  "/.canagent/",
  "/.sessions/",
  "/node_modules/",
  "/__pycache__/",
  "/.pytest_cache/",
  "/.mypy_cache/",
  "/.venv/",
  "/venv/",
  "/.git/",
];

export type SnapshotState =
  | { enabled: true; repo: string; workTree: string }
  | { enabled: false; reason: string };

let cachedState: SnapshotState | null = null;
let cachedCwd = "";
let availabilityWarned = false;

/** Human-readable reason the layer last disabled itself (for the UI). */
export function lastDisableReason(): string | null {
  return cachedState && !cachedState.enabled ? cachedState.reason : null;
}

function runGit(repo: string, workTree: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // `--git-dir` + `--work-tree` keep the shadow repo fully decoupled from
    // any real .git in the workspace (and from the user's global config).
    execFile(
      "git",
      ["--git-dir", repo, "--work-tree", workTree, ...args],
      { timeout: 30_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) reject(new Error(String(stderr || err.message).slice(0, 400)));
        else resolve(String(stdout));
      },
    );
  });
}

/** Ensure the shadow repo exists and is usable. Safe to call repeatedly. */
export async function ensureSnapshotRepo(cwd: string): Promise<SnapshotState> {
  if (cachedState && cachedCwd === cwd) {
    // SELF-HEAL (live 07/11): the shadow repo can VANISH mid-session (cleanup
    // tools, manual deletes) while the cached verdict still says enabled —
    // every batch then spams "fatal: not a git repository" and the safety
    // layer is silently gone. Re-validate the cached hit cheaply (one stat)
    // and re-init from scratch when the repo disappeared. A permanently
    // disabled verdict (git missing) is still cached — no per-batch re-probe.
    if (!cachedState.enabled || fs.existsSync(path.join(cachedState.repo, "HEAD"))) return cachedState;
    cachedState = null;
    availabilityWarned = false;
  }
  cachedCwd = cwd;
  const repo = path.join(cwd, SNAPSHOT_DIR, REPO_DIR);
  try {
    // git presence probe (the ONLY command run outside the shadow repo)
    await new Promise<void>((resolve, reject) =>
      execFile("git", ["--version"], { timeout: 10_000, windowsHide: true }, (e) => (e ? reject(e) : resolve())),
    );
    const headFile = path.join(repo, "HEAD");
    if (!fs.existsSync(headFile)) {
      await fsp.mkdir(path.dirname(repo), { recursive: true });
      // `git init` takes NO --git-dir/--work-tree prefixes (git rejects the
      // combination) — the repo path IS the argument.
      await new Promise<void>((resolve, reject) =>
        execFile("git", ["init", "--bare", "--quiet", repo], { timeout: 30_000, windowsHide: true }, (e) => (e ? reject(e) : resolve())),
      );
      // local identity + hygiene inside the shadow repo only
      for (const [k, v] of [
        ["user.name", "CanAgent Snapshots"],
        ["user.email", "canagent@local"],
        ["commit.gpgsign", "false"],
        ["core.autocrlf", "false"],
      ] as Array<[string, string]>)
        await runGit(repo, cwd, ["config", k, v]);
      const excludePath = path.join(repo, "info", "exclude");
      await fsp.mkdir(path.dirname(excludePath), { recursive: true });
      await fsp.writeFile(excludePath, EXCLUDES.map((e) => e.replace(/^\//, "")).join("\n") + "\n", "utf8");
      // EMPTY BASELINE commit (ROADMAP 0.1): the pre-batch design skipped the
      // snapshot on a CLEAN workspace — so the FIRST batch on a fresh folder
      // had nothing to undo TO. Baseline-always-exists + POST-batch commits
      // make `undo` correct even for batch #1 (reset to the empty baseline).
      await runGit(repo, cwd, ["commit", "--quiet", "--allow-empty", "-m", BASELINE_MSG]);
    }
    cachedState = { enabled: true, repo, workTree: cwd };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (!availabilityWarned) {
      availabilityWarned = true;
      console.error(`[snapshots] disabled: ${reason}`);
    }
    cachedState = { enabled: false, reason };
  }
  return cachedState;
}

/** Commit the current workspace state. Returns the commit subject, or null
 *  when nothing changed (skipped) or the layer is disabled. */
/** B4 — the newest snapshot commit hash (ledger + read-only diffs). */
export async function lastSnapshotHash(cwd: string): Promise<string | null> {
  const st = await ensureSnapshotRepo(cwd);
  if (!st.enabled) return null;
  try {
    return (await runGit(st.repo, st.workTree, ["log", "-1", "--format=%H"])).trim() || null;
  } catch {
    return null;
  }
}

/** B4 — READ-ONLY diff between two snapshot commits (no work-tree surgery:
 *  bisection = look, never checkout). Returns a capped unified diff. */
export async function diffSnapshots(cwd: string, hashA: string, hashB: string, cap = 6000): Promise<string | null> {
  const st = await ensureSnapshotRepo(cwd);
  if (!st.enabled) return null;
  try {
    const stat = (await runGit(st.repo, st.workTree, ["diff", "--stat", hashA, hashB])).trim();
    const full = (await runGit(st.repo, st.workTree, ["diff", hashA, hashB])).trim();
    const body =
      full.length > cap
        ? full.slice(0, cap) + "\n... (diff truncated — use bash `git --git-dir=.canagent/snapshots.git diff <h1> <h2> -- <file>` for a specific file)"
        : full;
    return (stat ? stat + "\n\n" : "") + body;
  } catch {
    return null;
  }
}

let commitFailStreak = 0;
export async function commitSnapshot(cwd: string, label: string): Promise<string | null> {
  const st = await ensureSnapshotRepo(cwd);
  if (!st.enabled) return null;
  try {
    await runGit(st.repo, st.workTree, ["add", "-A"]);
    // deterministic no-op detection (NOT error-text parsing: `commit --quiet`
    // exits 1 with EMPTY stderr when nothing changed — undetectable by message)
    const dirty = (await runGit(st.repo, st.workTree, ["status", "--porcelain"])).trim();
    if (!dirty) return null; // batch changed nothing → no snapshot noise
    await runGit(st.repo, st.workTree, ["commit", "--quiet", "-m", label]);
    commitFailStreak = 0;
    return (await runGit(st.repo, st.workTree, ["log", "-1", "--format=%s"])).trim();
  } catch (e) {
    // SPAM GUARD (live 07/11): a persistently broken repo logged this on
    // EVERY batch for the whole session. 3 consecutive failures → the layer
    // disables itself (one honest line) instead of one error per batch.
    if (++commitFailStreak >= 3) {
      commitFailStreak = 0;
      cachedState = { enabled: false, reason: "3 consecutive snapshot commits failed" };
      console.error("[snapshots] disabled after 3 consecutive commit failures — delete/.canagent or restart to re-probe");
    } else {
      console.error(`[snapshots] commit failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 250));
    }
    return null;
  }
}

/** Revert the workspace to the state BEFORE the newest snapshot (undo one
 *  batch). Returns the undone commit subject, or null when there is nothing
 *  to undo / the layer is disabled.
 *  DEEP-AUDIT GUARD (2026-11-04): a bare `reset --hard HEAD~1` also destroyed
 *  any UNCOMMITTED work (user edits made between agent batches, or the newest
 *  batch when its commit was still pending). Now dirty worktree state is
 *  committed to a preserved ref (`refs/canagent/pre-undo`) BEFORE the reset —
 *  nothing is ever unrecoverable. */
export async function undoLastSnapshot(cwd: string): Promise<string | null> {
  const st = await ensureSnapshotRepo(cwd);
  if (!st.enabled) return null;
  try {
    const count = Number((await runGit(st.repo, st.workTree, ["rev-list", "--count", "HEAD"])).trim() || "0");
    if (count < 2) return null; // baseline only → nothing user-facing to undo
    const subject = (await runGit(st.repo, st.workTree, ["log", "-1", "--format=%s"])).trim();
    const dirty = (await runGit(st.repo, st.workTree, ["status", "--porcelain"])).trim();
    let note = "";
    if (dirty) {
      // preserve every uncommitted byte as a ref BEFORE touching the worktree
      await runGit(st.repo, st.workTree, ["add", "-A"]);
      await runGit(st.repo, st.workTree, [
        "commit", "--quiet", "--allow-empty",
        "-m", "canagent: auto-save uncommitted work before undo (recoverable via refs/canagent/pre-undo)",
      ]);
      const saved = (await runGit(st.repo, st.workTree, ["rev-parse", "HEAD"])).trim();
      await runGit(st.repo, st.workTree, ["update-ref", "refs/canagent/pre-undo", saved]);
      // back to the newest BATCH commit — then the undo below removes exactly one batch
      await runGit(st.repo, st.workTree, ["reset", "--hard", "--quiet", "HEAD~1"]);
      note = " (uncommitted work auto-saved to refs/canagent/pre-undo)";
    }
    await runGit(st.repo, st.workTree, ["reset", "--hard", "--quiet", "HEAD~1"]);
    return subject + note;
  } catch (e) {
    console.error(`[snapshots] undo failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 250));
    return null;
  }
}

/** Newest-first snapshot list for the UI. */
export async function listSnapshots(cwd: string, limit = 20): Promise<Array<{ hash: string; subject: string; when: string }>> {
  const st = await ensureSnapshotRepo(cwd);
  if (!st.enabled) return [];
  try {
    const out = await runGit(st.repo, st.workTree, [
      "log", `-${limit}`, "--format=%h%x1f%s%x1f%ci",
    ]);
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, subject, when] = line.split("\x1f");
        return { hash, subject, when };
      });
  } catch {
    return [];
  }
}
