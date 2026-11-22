/* ── SESSION STORE (ROADMAP 0.6) — sessions can NEVER be lost silently ──
 *
 *  Live 31/10: a 72-message session file was deleted and the timeline was
 *  gone FOREVER — there was no undo, no trash, nothing. This module owns
 *  every session-file operation with three safety layers:
 *
 *  1. VERSION-BEFORE-OVERWRITE: re-persisting an existing file first copies
 *     it to `.sessions/.history/<name>.<stamp>.bak` (rolling window, min
 *     interval so the 15s auto-save heartbeat does not explode the folder).
 *  2. TRASH-ON-DELETE: deleting moves the file to `.sessions/.trash/` —
 *     unlink is FORBIDDEN here. The trash caps at maxTrash newest files.
 *  3. RESTORE: a trashed file returns to `.sessions/` under its original
 *     name (the current copy, if any, is versioned first). ── */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { hmacHex, verifyHmacHex } from "./util/installkey";

/* ── F13 (production hardening 2026-11-12): SESSION INTEGRITY ───────────
 * A .sessions file is plaintext, auto-restored at boot, and re-injected
 * VERBATIM into model history — any local process that could write it
 * would fabricate prior assistant statements, fake tool results and a
 * hijacked objective (the model itself is blocked from the dir; other
 * local processes are not). Every persist() now signs the exact file
 * bytes (HMAC, per-install key, sidecar `<file>.sig`); every load path
 * gates: OK → normal; UNSIGNED (pre-F13 legacy) → loads but the transcript
 * is marked unverified and no objective is seeded from it; TAMPERED →
 * refused (boot tries the next file; the endpoint returns an error). */
export type SessionVerdict = "ok" | "unsigned" | "tampered";

export interface SessionInfo {
  name: string;
  title?: string;
  created: string;
  messages: number;
}
export interface TrashInfo {
  file: string; // trash file name (with stamp)
  original: string; // the name it restores to
  when: string; // deletion stamp
}

const TRASH_DIR = ".trash";
const HISTORY_DIR = ".history";

const TRIVIAL_GREETING_RE =
  /^(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening)|thanks?|thank\s+you|ok|okay|مرحبا|مرحباً|اهلا|أهلا|أهلاً|السلام\s+عليكم|مساء\s+الخير|صباح\s+الخير|ازيك|إزيك|عامل\s+ايه|شكرا|شكراً|تمام)[!؟?.,\s]*$/i;

const LEADIN_STRIP_RE =
  /^(?:(?:please|plz)\s+)?(?:(?:can|could|would)\s+you\s+|i\s+want\s+you\s+to\s+|help\s+me\s+(?:to\s+)?)?(?:من\s+فضلك\s+|لو\s+سمحت\s+|ممكن\s+|عاوزك\s+|عايزك\s+|ابني\s+لي\s+|ابنيلي\s+|اعمل\s+لي\s+|اعملي\s+|أريد\s+|اريد\s+)?/i;

function clipTitle(s: string, max = 44): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const slice = clean.slice(0, max - 1);
  const lastSpace = slice.lastIndexOf(" ");
  return (lastSpace >= Math.floor(max * 0.55) ? slice.slice(0, lastSpace) : slice).trimEnd() + "…";
}

function cleanUserPromptLine(rawContent: string): string {
  const stripped = rawContent
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[attached\s+[^\]]*\]/gi, " ")
    .trim();
  const firstLine = stripped
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)/, "").trim())
    .find((l) => l.length > 0) || "";
  if (!firstLine) return "";

  const quoted = /["«“]([^"»”]{5,48})["»”]/.exec(firstLine);
  if (quoted && quoted[1].trim().length >= 5) {
    return clipTitle(quoted[1].trim(), 44);
  }

  let candidate = firstLine.replace(/[`*_~]+/g, "").replace(/\s+/g, " ").trim();
  const afterLead = candidate.replace(LEADIN_STRIP_RE, "").trim();
  if (afterLead.length >= 10) candidate = afterLead;
  candidate = candidate.replace(/[:؛]+$/, "").trim();
  return clipTitle(candidate, 44);
}

/** Derive a concise human-readable title from a session's saved messages
 *  (zero extra LLM calls, zero latency, works for both Arabic & English). */
export function deriveSessionTitle(raw: unknown[]): string | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const userTexts: string[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as { role?: unknown; content?: unknown };
    if (row.role !== "user" || typeof row.content !== "string") continue;
    const c = row.content.trim();
    if (!c) continue;
    if (/^(?:\[system\b|<mresult\b|\[batching law\]|\[round recovery\]|\[goal\b)/i.test(c)) continue;
    userTexts.push(c);
  }
  if (!userTexts.length) return undefined;
  const chosen = userTexts.find((t) => !TRIVIAL_GREETING_RE.test(t)) ?? userTexts[0];
  const title = cleanUserPromptLine(chosen);
  return title || undefined;
}

export class SessionStore {
  constructor(
    private cwd: string,
    private opts: { versionIntervalMs?: number; maxVersions?: number; maxTrash?: number } = {},
  ) {}

  private dir(): string {
    return path.join(this.cwd, ".sessions");
  }
  private trashDir(): string {
    return path.join(this.dir(), TRASH_DIR);
  }
  private historyDir(): string {
    return path.join(this.dir(), HISTORY_DIR);
  }
  file(name: string): string {
    return path.join(this.dir(), name);
  }
  private titlesFile(): string {
    return path.join(this.dir(), ".titles.meta");
  }
  private readTitles(): Record<string, string> {
    try {
      const raw = JSON.parse(fs.readFileSync(this.titlesFile(), "utf8"));
      return raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  /** Set or clear a custom human-readable title for a session. */
  async rename(name: string, title: string): Promise<boolean> {
    try {
      if (!fs.existsSync(this.file(name))) return false;
      await fsp.mkdir(this.dir(), { recursive: true });
      const titles = this.readTitles();
      const clean = title.trim().slice(0, 120);
      if (clean) titles[name] = clean;
      else delete titles[name];
      await fsp.writeFile(this.titlesFile(), JSON.stringify(titles, null, 2), "utf8");
      return true;
    } catch {
      return false;
    }
  }

  /** All session files, newest name first (names embed the creation stamp). */
  async list(): Promise<SessionInfo[]> {
    try {
      const files = (await fsp.readdir(this.dir())).filter((f) => f.endsWith(".json")).sort().reverse();
      const titles = this.readTitles();
      const out: SessionInfo[] = [];
      for (const f of files) {
        try {
          const raw = JSON.parse(await fsp.readFile(this.file(f), "utf8")) as unknown[];
          const effectiveTitle = titles[f] || (Array.isArray(raw) ? deriveSessionTitle(raw) : undefined);
          out.push({
            name: f,
            ...(effectiveTitle ? { title: effectiveTitle } : {}),
            created: f.replace("session-", "").replace("auto-", "").replace(".json", ""),
            messages: Array.isArray(raw) ? raw.length : 0,
          });
        } catch { /* skip corrupt */ }
      }
      return out;
    } catch {
      return [];
    }
  }

  /** Read one session file (raw rows) — null when missing/corrupt. */
  async read(name: string): Promise<unknown[] | null> {
    try {
      const raw = JSON.parse(await fsp.readFile(this.file(name), "utf8")) as unknown[];
      return Array.isArray(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  /** Write/overwrite a session file. Overwrites version the previous copy
   *  first (rolling window, min interval between versions). F13: the final
   *  bytes are HMAC-signed into a sidecar `<file>.sig`. */
  async persist(name: string, msgs: unknown[]): Promise<void> {
    const target = this.file(name);
    if (fs.existsSync(target)) await this.versionSnapshot(name, target);
    await fsp.mkdir(this.dir(), { recursive: true });
    // ATOMIC (deep audit P2-12): the 15s heartbeat overwrote the live file in
    // place — a mid-write crash left a corrupt session whose newest backup
    // was up to 5 minutes old. Temp + rename now.
    const tmp = `${target}.cantmp`;
    await fsp.writeFile(tmp, JSON.stringify(msgs, null, 2), "utf8");
    try {
      await fsp.rename(tmp, target);
    } catch {
      try { await fsp.unlink(target); } catch { /* absent — fine */ }
      await fsp.rename(tmp, target);
    }
    this.signFile(target);
  }

  private sigFile(file: string): string {
    return file + ".sig";
  }

  /** F13: sign the exact current bytes of a session file. */
  private signFile(file: string): void {
    try {
      fs.writeFileSync(this.sigFile(file), hmacHex(fs.readFileSync(file, "utf8")), "utf8");
    } catch { /* signing must never break the save */ }
  }

  /** F13: integrity verdict for a session file — ok / unsigned (legacy,
   *  loads marked unverified) / tampered (refused everywhere). */
  verify(name: string): SessionVerdict {
    const target = this.file(name);
    if (!fs.existsSync(target)) return "unsigned";
    const sigPath = this.sigFile(target);
    if (!fs.existsSync(sigPath)) return "unsigned";
    try {
      return verifyHmacHex(fs.readFileSync(target, "utf8"), fs.readFileSync(sigPath, "utf8").trim())
        ? "ok"
        : "tampered";
    } catch {
      return "tampered";
    }
  }

  /** F13: read + integrity verdict in one step (the load paths' entry). */
  async readVerified(name: string): Promise<{ rows: unknown[]; verdict: SessionVerdict } | null> {
    const rows = await this.read(name);
    if (rows === null) return null;
    return { rows, verdict: this.verify(name) };
  }

  /** Copy the current file into the rolling history window. Skipped when a
   *  version was taken more recently than versionIntervalMs (the 15s
   *  auto-save heartbeat must not spam the history folder). */
  private async versionSnapshot(name: string, target: string): Promise<void> {
    const interval = this.opts.versionIntervalMs ?? 5 * 60_000;
    const maxVersions = this.opts.maxVersions ?? 8;
    try {
      const hist = this.historyDir();
      await fsp.mkdir(hist, { recursive: true });
      const baks = (await fsp.readdir(hist)).filter((f) => f.startsWith(name + ".")).sort();
      if (baks.length) {
        const newest = await fsp.stat(path.join(hist, baks[baks.length - 1]));
        if (Date.now() - newest.mtimeMs < interval) return; // heartbeat — skip
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      await fsp.copyFile(target, path.join(hist, `${name}.${stamp}.bak`));
      while (baks.length + 1 > maxVersions) {
        const oldest = baks.shift()!;
        await fsp.rm(path.join(hist, oldest), { force: true });
      }
    } catch { /* versioning must never break the save */ }
  }

  /** DELETE = TRASH (never unlink). Returns false when the file is absent.
   *  F13: the sidecar signature is removed too — a restored trash item
   *  degrades to the SAFE unsigned path (marked, objective-free) rather
   *  than carrying a signature whose file it no longer matches. */
  async delete(name: string): Promise<boolean> {
    try {
      if (!fs.existsSync(this.file(name))) return false;
      await fsp.mkdir(this.trashDir(), { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      await fsp.rename(this.file(name), path.join(this.trashDir(), `${name}.${stamp}`));
      try { fs.rmSync(this.sigFile(this.file(name)), { force: true }); } catch { /* best effort */ }
      await this.pruneTrash();
      return true;
    } catch {
      return false;
    }
  }

  /** Keep only the newest maxTrash trashed files. */
  private async pruneTrash(): Promise<void> {
    const maxTrash = this.opts.maxTrash ?? 100;
    try {
      const files = (await fsp.readdir(this.trashDir())).sort();
      while (files.length > maxTrash) {
        const oldest = files.shift()!;
        await fsp.rm(path.join(this.trashDir(), oldest), { force: true });
      }
    } catch { /* pruning is best-effort */ }
  }

  /** Trash contents, newest first. */
  async trashList(): Promise<TrashInfo[]> {
    try {
      const files = (await fsp.readdir(this.trashDir())).sort().reverse();
      return files.map((f) => {
        // `<original>.<stamp>` — the original name ends at `.json`
        const cut = f.indexOf(".json.");
        return {
          file: f,
          original: cut >= 0 ? f.slice(0, cut + 5) : f,
          when: cut >= 0 ? f.slice(cut + 6).replace(/-/g, (m) => (m === "-" ? ":" : m)) : "",
        };
      });
    } catch {
      return [];
    }
  }

  /** Move a trashed file back to `.sessions/` under its original name. The
   *  current copy (if one exists) is versioned first — nothing is lost. */
  async restore(trashFile: string): Promise<string | null> {
    try {
      const safe = path.basename(trashFile);
      const cut = safe.indexOf(".json.");
      if (cut < 0) return null;
      const original = safe.slice(0, cut + 5); // includes ".json"
      const src = path.join(this.trashDir(), safe);
      if (!fs.existsSync(src)) return null;
      const dst = this.file(original);
      if (fs.existsSync(dst)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        await fsp.copyFile(dst, path.join(this.historyDir(), `${original}.${stamp}.bak`));
        await fsp.rm(dst, { force: true });
      }
      await fsp.rename(src, dst);
      return original;
    } catch {
      return null;
    }
  }
}

/* ─── ROADMAP (timeline-restore fix, 01/11): session rows → agent messages ──
 * This mapper used to keep only {role, content} — silently dropping
 * `toolCalls` from saved sessions. Restored turns then lost their whole
 * timeline: pure tool-call assistant rows came back EMPTY and renderRestored
 * had nothing to build chips from (user report 01/11 02:44). Lives here (pure
 * module, unit-testable without booting the server) — server.ts consumes it. */
export function sessionRowsToMsgs(raw: unknown[]): Array<{
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  tool_call_id?: string;
  toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  thinking?: string;
}> {
  return raw
    .filter((m): m is { role: string; content: string } =>
      typeof m === "object" && m !== null &&
      ["user", "assistant", "system", "tool"].includes((m as { role?: string }).role ?? "") &&
      typeof (m as { content?: unknown }).content === "string")
    .map((m) => {
      const row = m as {
        role: "user" | "assistant" | "system" | "tool"; content: string;
        tool_call_id?: string; toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>; thinking?: string;
      };
      return {
        role: row.role,
        content: row.content,
        ...(row.tool_call_id ? { tool_call_id: row.tool_call_id } : {}),
        ...(Array.isArray(row.toolCalls) && row.toolCalls.length ? { toolCalls: row.toolCalls } : {}),
        ...(typeof row.thinking === "string" && row.thinking ? { thinking: row.thinking } : {}),
      };
    });
}

/* ─────────────────────── flush timeout (item 1 confirmation) ───────────────
 * BENCH-0 follow-up (2026-11-13): the turn-end session flush must never
 * delay — or kill — the done event. The caller races the save against this
 * hard cap; on timeout/failure the turn still ends and the failure is
 * surfaced (the session file may simply miss the tail). */
export function withFlushTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: timed out after ${ms}ms`)), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}
