/* ── ISOLATED GIT WORKTREE SANDBOX MANAGER ──────────────────────────────
 * Creates and manages isolated git worktrees under `<repo>/.canagent/worktrees/<name>`
 * on branches `canagent/wt-<name>`, leaving the user's primary working tree and
 * checked-out branch untouched until an explicit `merge` is requested.
 *
 * Safety invariants:
 * - Only operates inside a real git repository with at least one commit (HEAD).
 * - Sanitizes worktree names (alphanumeric, -, _ only — zero path traversal).
 * - `.canagent/` is already ignored by snapshot.ts EXCLUDES and PROTECTED_STATE.
 * - Merge refuses if the main working tree has conflicting uncommitted changes
 *   and aborts cleanly on merge conflict so the main repo is never left dirty. */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { ensureHiddenDir } from "./util/hiddenDir";

const WORKTREES_REL = path.join(".canagent", "worktrees");
const BRANCH_PREFIX = "canagent/wt-";

export interface WorktreeInfo {
  name: string;
  branch: string;
  path: string;
  baseCommit: string;
  dirtyFiles?: number;
  commitsAhead?: number;
}

function runGit(cwd: string, args: string[], timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const msg = String(stderr || stdout || err.message).trim().slice(0, 600);
          reject(new Error(msg));
        } else {
          resolve(String(stdout));
        }
      },
    );
  });
}

function sanitizeName(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  if (!clean) throw new Error("worktree name must contain at least one letter or digit");
  return clean;
}

async function resolveGitRoot(cwd: string): Promise<string> {
  try {
    const out = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
    const root = out.trim();
    if (!root) throw new Error("not a git repository");
    return path.resolve(root);
  } catch {
    throw new Error("worktree requires a real git repository (no .git found in this workspace)");
  }
}

async function ensureGitIdentity(wtDir: string): Promise<void> {
  try {
    const name = (await runGit(wtDir, ["config", "user.name"])).trim();
    const email = (await runGit(wtDir, ["config", "user.email"])).trim();
    if (name && email) return;
  } catch { /* set local fallback below */ }
  await runGit(wtDir, ["config", "user.name", "CanAgent"]).catch(() => {});
  await runGit(wtDir, ["config", "user.email", "canagent@local"]).catch(() => {});
}

/** Create an isolated git worktree branched from current HEAD. */
export async function createWorktree(cwd: string, rawName: string): Promise<WorktreeInfo> {
  const root = await resolveGitRoot(cwd);
  const name = sanitizeName(rawName);
  const branch = `${BRANCH_PREFIX}${name}`;
  const wtBase = path.join(root, WORKTREES_REL);
  const wtPath = path.join(wtBase, name);

  if (fs.existsSync(wtPath)) {
    throw new Error(`worktree "${name}" already exists at ${wtPath}`);
  }

  let baseCommit: string;
  try {
    baseCommit = (await runGit(root, ["rev-parse", "HEAD"])).trim();
  } catch {
    throw new Error("git repository has no commits yet (HEAD missing) — create an initial commit first");
  }

  await ensureHiddenDir(wtBase);

  // Clean up any stale branch of the same name if its worktree was previously removed manually
  await runGit(root, ["worktree", "prune"]).catch(() => {});
  try {
    await runGit(root, ["worktree", "add", "-b", branch, wtPath, baseCommit]);
  } catch (err) {
    throw new Error(`failed to create worktree "${name}": ${(err as Error).message}`);
  }

  const meta = { name, branch, path: wtPath, baseCommit, createdAt: new Date().toISOString() };
  try {
    await fsp.writeFile(path.join(wtBase, `${name}.meta.json`), JSON.stringify(meta, null, 2), "utf8");
  } catch { /* metadata is best-effort */ }

  return { name, branch, path: wtPath, baseCommit };
}

/** List all active CanAgent-managed worktrees for this repository. */
export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  const root = await resolveGitRoot(cwd);
  const wtBase = path.join(root, WORKTREES_REL);
  if (!fs.existsSync(wtBase)) return [];

  const entries = fs.readdirSync(wtBase, { withFileTypes: true }).filter((e) => e.isDirectory());
  const out: WorktreeInfo[] = [];

  for (const ent of entries) {
    const wtPath = path.join(wtBase, ent.name);
    const metaPath = path.join(wtBase, `${ent.name}.meta.json`);
    let meta: Partial<WorktreeInfo> = {};
    try {
      if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    } catch { /* ignore */ }
    const branch = meta.branch ?? `${BRANCH_PREFIX}${ent.name}`;
    const baseCommit = meta.baseCommit ?? "HEAD";
    let dirtyFiles = 0;
    let commitsAhead = 0;
    try {
      const st = await runGit(wtPath, ["status", "--porcelain"]);
      dirtyFiles = st.split(/\r?\n/).filter((l) => l.trim()).length;
    } catch { /* not valid worktree */ continue; }
    try {
      const cnt = await runGit(wtPath, ["rev-list", "--count", `${baseCommit}..HEAD`]);
      commitsAhead = Number(cnt.trim()) || 0;
    } catch { commitsAhead = 0; }
    out.push({ name: ent.name, branch, path: wtPath, baseCommit, dirtyFiles, commitsAhead });
  }
  return out;
}

/** Inspect status + stat + unified diff of changes inside a worktree vs its base commit. */
export async function diffWorktree(cwd: string, rawName: string): Promise<string> {
  const root = await resolveGitRoot(cwd);
  const name = sanitizeName(rawName);
  const wtBase = path.join(root, WORKTREES_REL);
  const wtPath = path.join(wtBase, name);
  if (!fs.existsSync(wtPath)) throw new Error(`worktree "${name}" does not exist`);

  let baseCommit = "HEAD";
  const metaPath = path.join(wtBase, `${name}.meta.json`);
  try {
    if (fs.existsSync(metaPath)) {
      const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (typeof parsed.baseCommit === "string" && parsed.baseCommit) baseCommit = parsed.baseCommit;
    }
  } catch { /* fallback HEAD */ }

  const status = (await runGit(wtPath, ["status", "--short"])).trim();
  const stat = (await runGit(wtPath, ["diff", "--stat", baseCommit])).trim();
  const diff = (await runGit(wtPath, ["diff", baseCommit])).trim();

  const parts: string[] = [`Worktree "${name}" (${wtPath}) vs ${baseCommit.slice(0, 8)}:`];
  if (status) parts.push(`Working tree status:\n${status}`);
  if (stat) parts.push(`Diff stat:\n${stat}`);
  if (diff) {
    parts.push(diff.length > 8000 ? `Unified diff (truncated):\n${diff.slice(0, 8000)}\n…[truncated]` : `Unified diff:\n${diff}`);
  }
  if (!status && !stat && !diff) parts.push("(no changes yet)");
  return parts.join("\n\n");
}

/** Commit any pending changes in the worktree and merge cleanly into the main branch. */
export async function mergeWorktree(cwd: string, rawName: string): Promise<{ mergedCommit: string; summary: string }> {
  const root = await resolveGitRoot(cwd);
  const name = sanitizeName(rawName);
  const wtBase = path.join(root, WORKTREES_REL);
  const wtPath = path.join(wtBase, name);
  const branch = `${BRANCH_PREFIX}${name}`;
  if (!fs.existsSync(wtPath)) throw new Error(`worktree "${name}" does not exist`);

  // Check main repo working tree is clean (ignoring untracked .canagent/)
  const mainStatus = (await runGit(root, ["status", "--porcelain"])).split(/\r?\n/).filter((l) => {
    const t = l.trim();
    return t && !t.endsWith(".canagent") && !t.includes(".canagent/");
  });
  if (mainStatus.length > 0) {
    throw new Error(
      `refused to merge worktree "${name}": main workspace has uncommitted changes (${mainStatus.length} item(s)). Commit or stash them first.`,
    );
  }

  // Stage & commit any uncommitted work inside the worktree
  await ensureGitIdentity(wtPath);
  const wtStatus = (await runGit(wtPath, ["status", "--porcelain"])).trim();
  if (wtStatus) {
    await runGit(wtPath, ["add", "-A"]);
    await runGit(wtPath, ["commit", "-m", `canagent(worktree/${name}): snapshot changes`]);
  }

  // Merge the worktree branch into main repo's current branch
  await ensureGitIdentity(root);
  try {
    const mergeOut = (await runGit(root, ["merge", "--no-edit", branch])).trim();
    const mergedCommit = (await runGit(root, ["rev-parse", "--short", "HEAD"])).trim();
    return { mergedCommit, summary: mergeOut || `Merged ${branch} at ${mergedCommit}` };
  } catch (err) {
    await runGit(root, ["merge", "--abort"]).catch(() => {});
    throw new Error(`merge conflict merging worktree "${name}" (aborted cleanly, main workspace untouched): ${(err as Error).message}`);
  }
}

/** Remove a worktree directory, prune git metadata, and delete its temporary branch. */
export async function removeWorktree(cwd: string, rawName: string): Promise<string> {
  const root = await resolveGitRoot(cwd);
  const name = sanitizeName(rawName);
  const wtBase = path.join(root, WORKTREES_REL);
  const wtPath = path.join(wtBase, name);
  const metaPath = path.join(wtBase, `${name}.meta.json`);
  const branch = `${BRANCH_PREFIX}${name}`;

  if (fs.existsSync(wtPath)) {
    try {
      await runGit(root, ["worktree", "remove", "--force", wtPath]);
    } catch {
      await fsp.rm(wtPath, { recursive: true, force: true }).catch(() => {});
    }
  }
  await fsp.rm(metaPath, { force: true }).catch(() => {});
  await runGit(root, ["worktree", "prune"]).catch(() => {});
  await runGit(root, ["branch", "-D", branch]).catch(() => {});
  return `Removed worktree "${name}" and branch "${branch}".`;
}
