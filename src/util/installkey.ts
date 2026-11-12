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

export function installKeyPath(): string {
  if (process.env.CANAGENT_INSTALL_KEY) return process.env.CANAGENT_INSTALL_KEY;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "CanAgent", "install.key");
}

/** F12: the app's per-install data directory (browser profile, future
 *  state) — OUTSIDE any workspace, following the same root as the signing
 *  key (CANAGENT_INSTALL_KEY redirects it for tests/portable installs). */
export function installDataDir(): string {
  if (process.env.CANAGENT_INSTALL_KEY) return path.dirname(process.env.CANAGENT_INSTALL_KEY);
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "CanAgent");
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

/** Test seam: drop the cached key so a redirected CANAGENT_INSTALL_KEY path
 *  takes effect (each test file is its own process, so this is mostly for
 *  in-file scenario switches). */
export function _resetForTests(): void {
  cached = null;
}
