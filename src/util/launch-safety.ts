/* F4 (production hardening 2026-11-12): launch-safety for OS handoff.
 *
 * Two pure predicates guarding every place CanAgent hands a target to the
 * operating system:
 *
 * - isSafeExternalUrl — the Electron window-open handler called
 *   shell.openExternal on ANY non-self URL: file:, ms-msdt:, search-ms: and
 *   custom protocol handlers all reach the OS default handler — a
 *   prompt-injection → OS-launch primitive the moment the UI renders its
 *   first markdown link. Now http(s) only; everything else is refused
 *   (fail-closed).
 *
 * - isSafeOpenTarget — the Files-panel "open" action ran
 *   `cmd.exe /c start "" <abs>` on any workspace file. The PATH was
 *   workspace-confined, but the CONTENT is model-writable: a prompt-injected
 *   model can plant evil.bat / evil.url / evil.lnk and wait for one user
 *   click — arbitrary code execution with no approval gate (fs/act bypasses
 *   the bash/write approval flow entirely). Now a strict allowlist of
 *   non-executable document/image/data extensions; anything unknown is
 *   refused. "edit" (notepad) is unaffected by design — a text editor never
 *   executes what it shows.
 *
 * Pure module (node:path only) — unit-testable without Electron or the
 * server. Consumed by electron/main.cjs (via dist/) and server.ts. */

import path from "node:path";

/** Only web URLs reach the OS handler. `new URL` lowercases the protocol and
 *  rejects garbage, so `javascript:`, `file:`, `ms-msdt:`, `search-ms:` and
 *  every custom scheme falls through to false. */
export function isSafeExternalUrl(url: string): boolean {
  const raw = String(url ?? "").trim();
  if (!raw) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" || parsed.protocol === "http:";
}

/** The open-with-OS-handler allowlist: plain text/data, images, and macro-
 *  FREE modern office formats. Deliberately NOT openable: executables,
 *  scripts, shortcuts (.url/.lnk), macro carriers (.docm/.xlsm/.pptm), the
 *  legacy macro-capable formats (.doc/.xls/.ppt), scriptable web formats
 *  (.html/.svg/.xml) and every unknown extension. */
const SAFE_OPEN_EXTENSIONS = new Set([
  // plain text / data
  "txt", "md", "markdown", "log", "csv", "tsv", "json", "yaml", "yml", "ini", "cfg", "conf",
  // images
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico",
  // documents
  "pdf", "docx", "xlsx", "pptx",
]);

export function isSafeOpenTarget(p: string): boolean {
  const ext = path.extname(String(p ?? "")).replace(/^\./, "").toLowerCase();
  return SAFE_OPEN_EXTENSIONS.has(ext);
}
