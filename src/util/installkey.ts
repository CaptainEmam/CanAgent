/* F8 (production hardening 2026-11-12): the per-install signing key.
 *
 * Workflow run records (.canagent/workflows/runs/*.json) are replayed on
 * resume/amend/fill/answer — a tampered record could inject RECORDED
 * world/files/git outcomes into a replayed run (journal poisoning). Every
 * record is now HMAC-signed with this key (engine persist/integrity gate).
 *
 * Key material: 32 random bytes generated ONCE per machine, stored hex at
 * %LOCALAPPDATA%\CanAgent\install.key (POSIX: ~/.canagent/install.key),
 * user-private ACL best-effort. The model can NEVER read it: read/write
 * tools are workspace-jailed and bashguard denies the filename outright.
 * CANAGENT_INSTALL_KEY overrides the path (tests / portable installs).
 *
 * Honest threat model: a same-user local process can read this file too —
 * the signature defends against the MODEL, casual tampering, and cross-
 * machine record transplant; DPAPI wrapping of the key file itself is F9. */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let cached: Buffer | null = null;
let configuredDataDir: string | null = null;

export type DataDirSource =
  | "env:CANAGENT_INSTALL_KEY"
  | "env:CANAGENT_DATA_DIR"
  | "config"
  | "env:LOCALAPPDATA"
  | "default";

/** Expand leading `~/` or `~\` to the user's home directory. */
function expandHome(p: string): string {
  const s = p.trim();
  if (s === "~") return os.homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

/** Platform-native default data dir with automatic legacy preservation:
 *  - Windows: `%USERPROFILE%\AppData\Local\CanAgent`
 *  - Existing POSIX installs that already have `~/AppData/Local/CanAgent/install.key`:
 *    keep that directory automatically so existing API keys & HMAC signatures never break.
 *  - Fresh macOS installs: `~/Library/Application Support/CanAgent`
 *  - Fresh Linux/POSIX installs: `$XDG_DATA_HOME/canagent` or `~/.local/share/canagent` */
export function defaultPlatformDataDir(): string {
  if (process.platform === "win32") {
    return path.join(os.homedir(), "AppData", "Local", "CanAgent");
  }
  const legacyDir = path.join(os.homedir(), "AppData", "Local", "CanAgent");
  try {
    if (fs.existsSync(path.join(legacyDir, "install.key"))) return legacyDir;
  } catch { /* ignore fs probe error */ }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "CanAgent");
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  return path.join(xdg || path.join(os.homedir(), ".local", "share"), "canagent");
}

/** Set the configured dataDir (from `canagent.config.json`) and invalidate
 *  the in-process key cache so subsequent reads resolve the active directory. */
export function setConfiguredDataDir(dir: string | null | undefined): void {
  const raw = typeof dir === "string" ? dir.trim() : "";
  const next = raw ? path.resolve(expandHome(raw)) : null;
  if (next !== configuredDataDir) {
    configuredDataDir = next;
    cached = null;
  }
}

export function getConfiguredDataDir(): string | null {
  return configuredDataDir;
}

/** Resolve the active per-install data directory and report which source won:
 *  1. `CANAGENT_INSTALL_KEY` (explicit test / portable key file override)
 *  2. `CANAGENT_DATA_DIR` (explicit cross-platform env override)
 *  3. `dataDir` in `canagent.config.json` (user preference)
 *  4. `LOCALAPPDATA` (Windows OS env / legacy POSIX `LOCALAPPDATA=...`)
 *  5. Platform default (`defaultPlatformDataDir()`) */
export function resolveInstallDataDir(): { dir: string; source: DataDirSource } {
  const keyEnv = process.env.CANAGENT_INSTALL_KEY?.trim();
  if (keyEnv) return { dir: path.dirname(keyEnv), source: "env:CANAGENT_INSTALL_KEY" };
  const dataEnv = process.env.CANAGENT_DATA_DIR?.trim();
  if (dataEnv) return { dir: path.resolve(expandHome(dataEnv)), source: "env:CANAGENT_DATA_DIR" };
  if (configuredDataDir) return { dir: configuredDataDir, source: "config" };
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (localAppData) return { dir: path.join(localAppData, "CanAgent"), source: "env:LOCALAPPDATA" };
  return { dir: defaultPlatformDataDir(), source: "default" };
}

export function installKeyPath(): string {
  const keyEnv = process.env.CANAGENT_INSTALL_KEY?.trim();
  if (keyEnv) return keyEnv;
  return path.join(installDataDir(), "install.key");
}

/** F12: the app's per-install data directory (install.key, browser profile) —
 *  OUTSIDE any workspace, following the same root as the signing key. */
export function installDataDir(): string {
  return resolveInstallDataDir().dir;
}

function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isInsideDir(child: string, parent: string): boolean {
  const rc = path.resolve(child);
  const rp = path.resolve(parent);
  const rel = path.relative(
    process.platform === "win32" ? rp.toLowerCase() : rp,
    process.platform === "win32" ? rc.toLowerCase() : rc,
  );
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Validate a user-supplied custom dataDir path before saving or migrating. */
export function validateDataDir(
  rawDir: string,
  workspaceDir?: string,
): { ok: true; dir: string } | { ok: false; error: string } {
  if (typeof rawDir !== "string" || !rawDir.trim()) {
    return { ok: false, error: "dataDir cannot be empty" };
  }
  if (rawDir.includes("\0")) {
    return { ok: false, error: "dataDir contains invalid null characters" };
  }
  const expanded = expandHome(rawDir);
  if (!path.isAbsolute(expanded)) {
    return {
      ok: false,
      error: "dataDir must be an absolute path (for example ~/.local/share/canagent or D:\\CanAgentData)",
    };
  }
  const resolved = path.resolve(expanded);
  if (/[\\/]\.git(?:[\\/]|$)/i.test(resolved)) {
    return { ok: false, error: "refused: dataDir cannot be inside a .git directory" };
  }
  if (workspaceDir && workspaceDir.trim()) {
    const ws = path.resolve(workspaceDir);
    const home = path.resolve(os.homedir());
    const root = path.parse(ws).root;
    if (samePath(resolved, ws)) {
      return { ok: false, error: "refused: dataDir cannot be the active workspace directory (keeps install.key and browser cookies out of model/git reach)" };
    }
    // Enforce strict outside-workspace isolation when workspace is a real project folder
    // (skip when packaged Electron initially boots with workspace === bare home directory).
    if (!samePath(ws, home) && !samePath(ws, root) && isInsideDir(resolved, ws)) {
      return { ok: false, error: "refused: dataDir must be outside the active workspace directory (keeps install.key and browser cookies out of model/git reach)" };
    }
  }
  try {
    fs.mkdirSync(resolved, { recursive: true });
    const probe = path.join(resolved, `.canagent-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
  } catch (e) {
    return {
      ok: false,
      error: `dataDir is not writable (${resolved}): ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  return { ok: true, dir: resolved };
}

function copyInstallKeySafe(srcKeyPath: string, dstKeyPath: string): { copied: boolean; error?: string } {
  if (samePath(srcKeyPath, dstKeyPath)) return { copied: false };
  if (fs.existsSync(dstKeyPath)) return { copied: false };
  let hex = "";
  try {
    hex = fs.readFileSync(srcKeyPath, "utf8").trim();
  } catch {
    return { copied: false };
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return { copied: false };
  try {
    fs.mkdirSync(path.dirname(dstKeyPath), { recursive: true });
    fs.writeFileSync(dstKeyPath, hex + "\n", { mode: 0o600 });
    try { fs.chmodSync(dstKeyPath, 0o600); } catch { /* Windows: best-effort */ }
    const verify = fs.readFileSync(dstKeyPath, "utf8").trim();
    if (verify !== hex) {
      return { copied: false, error: "copied install.key failed verification" };
    }
    return { copied: true };
  } catch (e) {
    return { copied: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Safely switch `configuredDataDir` (or reset to default when `nextRawDir` is empty).
 *  Copies `install.key` first and verifies byte-for-byte before switching so
 *  sealed API keys and session/workflow HMAC signatures remain valid. Never deletes
 *  the old directory. */
export function applyDataDirChange(
  nextRawDir: string,
  opts?: { workspaceDir?: string },
): {
  ok: true;
  savedDir: string;
  effectiveDir: string;
  source: DataDirSource;
  keyMigrated: boolean;
  keyChanged: boolean;
  envShadowed: boolean;
} | { ok: false; error: string } {
  const prevKeyPath = installKeyPath();
  const prevKeyHex = (() => {
    try {
      const h = fs.readFileSync(prevKeyPath, "utf8").trim();
      return /^[0-9a-fA-F]{64}$/.test(h) ? h.toLowerCase() : null;
    } catch {
      return cached ? cached.toString("hex") : null;
    }
  })();

  const trimmed = String(nextRawDir ?? "").trim();
  let targetConfigDir: string | null = null;
  if (trimmed !== "") {
    const v = validateDataDir(trimmed, opts?.workspaceDir);
    if (!v.ok) return v;
    targetConfigDir = v.dir;
  }

  // Determine the target key path that will be active if env vars do not shadow config
  const fallbackTargetDir = targetConfigDir
    ?? (process.env.LOCALAPPDATA?.trim() ? path.join(process.env.LOCALAPPDATA.trim(), "CanAgent") : defaultPlatformDataDir());
  const targetKeyPath = path.join(fallbackTargetDir, "install.key");

  let keyMigrated = false;
  if (prevKeyHex && !samePath(prevKeyPath, targetKeyPath) && !fs.existsSync(targetKeyPath)) {
    if (fs.existsSync(prevKeyPath)) {
      const cp = copyInstallKeySafe(prevKeyPath, targetKeyPath);
      if (cp.error) return { ok: false, error: `failed to copy install.key safely: ${cp.error}` };
      keyMigrated = cp.copied;
    } else {
      try {
        fs.mkdirSync(path.dirname(targetKeyPath), { recursive: true });
        fs.writeFileSync(targetKeyPath, prevKeyHex + "\n", { mode: 0o600 });
        try { fs.chmodSync(targetKeyPath, 0o600); } catch { /* best-effort */ }
        keyMigrated = true;
      } catch (e) {
        return { ok: false, error: `failed to persist install.key: ${e instanceof Error ? e.message : String(e)}` };
      }
    }
  }

  setConfiguredDataDir(targetConfigDir);
  const resolved = resolveInstallDataDir();
  const envShadowed = resolved.source === "env:CANAGENT_INSTALL_KEY" || resolved.source === "env:CANAGENT_DATA_DIR";

  const nextKeyHex = (() => {
    try {
      const h = fs.readFileSync(installKeyPath(), "utf8").trim();
      return /^[0-9a-fA-F]{64}$/.test(h) ? h.toLowerCase() : null;
    } catch {
      return null;
    }
  })();
  const keyChanged = Boolean(prevKeyHex && nextKeyHex && prevKeyHex !== nextKeyHex);

  return {
    ok: true,
    savedDir: targetConfigDir ?? "",
    effectiveDir: resolved.dir,
    source: resolved.source,
    keyMigrated,
    keyChanged,
    envShadowed,
  };
}

/** The 32-byte install key — generated once, cached for the process. */
export function getInstallKey(): Buffer {
  if (cached) return cached;
  const p = installKeyPath();
  try {
    const hex = fs.readFileSync(p, "utf8").trim();
    if (/^[0-9a-fA-F]{64}$/.test(hex)) {
      cached = Buffer.from(hex, "hex");
      return cached;
    }
  } catch { /* missing → generate below */ }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, key.toString("hex") + "\n", { mode: 0o600 });
  try { fs.chmodSync(p, 0o600); } catch { /* Windows: chmod is best-effort (read-only bit) */ }
  cached = key;
  return cached;
}

/** HMAC-SHA256 hex over a canonical payload string. */
export function hmacHex(payload: string): string {
  return crypto.createHmac("sha256", getInstallKey()).update(payload, "utf8").digest("hex");
}

/** Constant-time verification; malformed signatures are simply false. */
export function verifyHmacHex(payload: string, sigHex: string): boolean {
  const a = Buffer.from(String(sigHex ?? ""), "utf8");
  const b = Buffer.from(hmacHex(payload), "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Test seam: drop the cached key and configuredDataDir override so a
 *  redirected path takes effect cleanly across test scenarios. */
export function _resetForTests(): void {
  cached = null;
  configuredDataDir = null;
}
