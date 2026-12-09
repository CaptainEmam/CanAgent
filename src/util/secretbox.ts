/* F9 (production hardening 2026-11-12): at-rest sealing for stored secrets.
 *
 * The config file held the cloud API key in PLAINTEXT — the most common real
 * leak (config backups, screen shares, demo `cat`, stolen laptop) exposed a
 * live credential. It is now stored SEALED: AES-256-GCM under a key derived
 * (HKDF-SHA256, dedicated salt/info) from the per-install signing key — the
 * same model never reuses the signing key material directly. Format:
 *   "enc1:" + base64(iv[12] | authTag[16] | ciphertext)
 *
 * HONEST BOUNDARY: this protects the credential AT REST (backups, leaks,
 * other machines) exactly as far as DPAPI CurrentUser scope would — a
 * process running AS THE SAME USER can still derive the key. The model can
 * never reach either secret: read/write/edit tools are workspace-jailed and
 * bashguard denies both filenames outright.
 *
 * Pure module over installkey — unit-testable with a redirected key path. */

import crypto from "node:crypto";
import { getInstallKey } from "./installkey";

const PREFIX = "enc1:";
let encKey: Buffer | null = null;

function key(): Buffer {
  if (!encKey) {
    encKey = Buffer.from(
      crypto.hkdfSync("sha256", getInstallKey(), Buffer.from("canagent.config.apiKey.v1"), Buffer.alloc(0), 32),
    );
  }
  return encKey;
}

/** True when the value is in sealed form (never resolve-log a sealed blob). */
export function isSealedSecret(v: unknown): boolean {
  return typeof v === "string" && v.startsWith(PREFIX);
}

export function sealSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), enc]).toString("base64");
}

/** Decrypt; ANY failure (wrong machine, corrupted blob, tampered tag) → null. */
export function openSecret(sealed: string): string | null {
  try {
    if (!isSealedSecret(sealed)) return null;
    const raw = Buffer.from(sealed.slice(PREFIX.length), "base64");
    if (raw.length < 12 + 16 + 1) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const enc = raw.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Clear the cached HKDF encryption key (used after dataDir/install.key changes
 *  and in unit tests alongside installkey._resetForTests). */
export function resetSecretBoxCache(): void {
  encKey = null;
}

/** Test seam alongside installkey._resetForTests. */
export function _resetForTests(): void {
  encKey = null;
}
