import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";

const MANAGED_DOT_DIRS = new Set([".canagent", ".sessions"]);
const hiddenApplied = new Set<string>();
const gitExcluded = new Set<string>();

/** Walk up from `dirPath` to locate the enclosing `.canagent` or `.sessions`
 *  root directory, if any. */
function findManagedRoot(dirPath: string): string | null {
  let cur = path.resolve(dirPath);
  for (let i = 0; i < 8; i++) {
    if (MANAGED_DOT_DIRS.has(path.basename(cur))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/** Mark a directory with the Windows Hidden attribute (+H), mirroring how
 *  `git init` hides `.git` in Windows File Explorer. No-op on macOS/Linux
 *  (where dot-prefixed directories are already hidden by the OS). */
export function hideDirOnWindows(dirPath: string, force = false): void {
  if (process.platform !== "win32") return;
  const abs = path.resolve(dirPath);
  const key = abs.toLowerCase();
  if (!force && hiddenApplied.has(key)) return;
  try {
    if (!fs.existsSync(abs)) return;
    execFileSync("attrib.exe", ["+H", abs], {
      windowsHide: true,
      stdio: "ignore",
      timeout: 2000,
    });
    hiddenApplied.add(key);
  } catch {
    /* best-effort: never fail workspace operations if attrib is unavailable */
  }
}

/** If `workspaceDir` is inside (or is the root of) a Git repository whose `.git`
 *  is a directory, append `.canagent/` and `.sessions/` to `.git/info/exclude`
 *  (local-only git exclude; NEVER modifies the user's tracked `.gitignore`). */
export function ensureWorkspaceGitExclude(workspaceDir: string, force = false): void {
  const absWs = path.resolve(workspaceDir);
  const key = absWs.toLowerCase();
  if (!force && gitExcluded.has(key)) return;
  gitExcluded.add(key);
  try {
    let cur = absWs;
    let dotGit: string | null = null;
    for (let i = 0; i < 6; i++) {
      const candidate = path.join(cur, ".git");
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
          dotGit = candidate;
          break;
        }
      } catch {
        /* next */
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    if (!dotGit) return;
    const infoDir = path.join(dotGit, "info");
    const excludeFile = path.join(infoDir, "exclude");
    fs.mkdirSync(infoDir, { recursive: true });
    const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf8") : "";
    const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
    const needed: string[] = [];
    if (!lines.has(".canagent/") && !lines.has(".canagent")) needed.push(".canagent/");
    if (!lines.has(".sessions/") && !lines.has(".sessions")) needed.push(".sessions/");
    if (needed.length === 0) return;
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    const header = existing.includes("# CanAgent local workspace metadata")
      ? ""
      : "# CanAgent local workspace metadata (auto-excluded; does not modify .gitignore)\n";
    fs.appendFileSync(excludeFile, `${prefix}${header}${needed.join("\n")}\n`, "utf8");
  } catch {
    /* best-effort: never fail on read-only or unusual .git setups */
  }
}

function finalizeManagedDir(dirPath: string, createdFresh: boolean): void {
  const root = findManagedRoot(dirPath);
  if (root) {
    hideDirOnWindows(root, createdFresh);
    ensureWorkspaceGitExclude(path.dirname(root), createdFresh);
  }
  const abs = path.resolve(dirPath);
  if (path.basename(abs).startsWith(".") && abs !== root) {
    hideDirOnWindows(abs, createdFresh);
  }
}

/** Sync `mkdirSync(..., { recursive: true })` + Windows Hidden attribute + local
 *  `.git/info/exclude` for `.canagent` / `.sessions` workspace metadata dirs. */
export function ensureHiddenDirSync(dirPath: string): void {
  const root = findManagedRoot(dirPath);
  const createdFresh = root ? !fs.existsSync(root) : !fs.existsSync(dirPath);
  fs.mkdirSync(dirPath, { recursive: true });
  finalizeManagedDir(dirPath, createdFresh);
}

/** Async `fsp.mkdir(..., { recursive: true })` + Windows Hidden attribute + local
 *  `.git/info/exclude` for `.canagent` / `.sessions` workspace metadata dirs. */
export async function ensureHiddenDir(dirPath: string): Promise<void> {
  const root = findManagedRoot(dirPath);
  const createdFresh = root ? !fs.existsSync(root) : !fs.existsSync(dirPath);
  await fsp.mkdir(dirPath, { recursive: true });
  finalizeManagedDir(dirPath, createdFresh);
}
