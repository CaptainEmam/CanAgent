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
          out.push({
            name: f,
            ...(titles[f] ? { title: titles[f] } : {}),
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
   *  first (rolling window, min interval between versions). */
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

  /** DELETE = TRASH (never unlink). Returns false when the file is absent. */
  async delete(name: string): Promise<boolean> {
    try {
      if (!fs.existsSync(this.file(name))) return false;
      await fsp.mkdir(this.trashDir(), { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      await fsp.rename(this.file(name), path.join(this.trashDir(), `${name}.${stamp}`));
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
