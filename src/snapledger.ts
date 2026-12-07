/* ── B4-lite — Snapshot verdict ledger (SAFE bisection) ────────────────
 * Work-tree checkout bisection is too dangerous on user code. The safe
 * equivalent: every snapshot batch records its verification verdict
 * (green/red) as tests run; when the suite goes red, the agent diffs the
 * last GREEN batch against the breaking one — READ-ONLY `git diff` between
 * two shadow commits, zero work-tree surgery. Pure merge/verdict logic is
 * tested in snapledger.test.cjs; file IO is best-effort and never fatal. */
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { ensureHiddenDirSync } from "./util/hiddenDir";

export interface LedgerEntry {
  n: number; // 1-based batch index
  hash: string;
  subject: string;
  files: string[];
  /** "fatal" (final-audit 4): the turn crashed before any verification — the
   *  newest batch holds PARTIAL, unverified work and must never be presented
   *  as an unjudged (null) baseline for bisection. */
  verdict: "green" | "red" | "fatal" | null;
  ts: number;
}

export const LEDGER_FILE = path.join(".canagent", "snapshots.ledger.json");

/** Pure: append/replace an entry by batch index (n), keeping order. */
export function mergeEntry(existing: LedgerEntry[] | null, entry: LedgerEntry): LedgerEntry[] {
  const list = Array.isArray(existing) ? existing.filter((e) => e.n !== entry.n) : [];
  list.push(entry);
  list.sort((a, b) => a.n - b.n);
  return list.slice(-200); // bounded ledger
}

/** Pure: set the verdict on the NEWEST entry (the work it describes is what
 *  the verification just judged). */
export function markLastVerdict(entries: LedgerEntry[], verdict: "green" | "red" | "fatal"): LedgerEntry[] {
  if (entries.length === 0) return entries;
  const out = entries.slice();
  out[out.length - 1] = { ...out[out.length - 1], verdict };
  return out;
}

/** Pure: the newest verified-green batch — the bisection base. */
export function findLastGreen(entries: LedgerEntry[]): LedgerEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].verdict === "green") return entries[i];
  return null;
}

function ledgerPath(cwd: string): string {
  return path.join(cwd, LEDGER_FILE);
}

export function loadLedger(cwd: string): LedgerEntry[] {
  try {
    const raw = fs.readFileSync(ledgerPath(cwd), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_LIMIT_MS = 200;
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function withLedgerLock<T>(cwd: string, fn: () => T): T {
  const dir = path.join(cwd, ".canagent");
  const lockFile = path.join(dir, "snapshots.ledger.lock");
  let fd: number | null = null;
  try {
    ensureHiddenDirSync(dir);
    const deadline = Date.now() + LOCK_WAIT_LIMIT_MS;
    while (true) {
      try {
        fd = fs.openSync(lockFile, "wx");
        fs.writeSync(fd, `${process.pid}:${Date.now()}`);
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "EEXIST") break; // best-effort observability — never fatal
        try {
          const st = fs.statSync(lockFile);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            fs.unlinkSync(lockFile);
            continue;
          }
        } catch {
          continue; // lock disappeared between open and stat
        }
        if (Date.now() >= deadline) break; // bounded wait — never stall caller
        try { Atomics.wait(SLEEP_BUF, 0, 0, 10); } catch { break; }
      }
    }
    return fn();
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
    }
  }
}

export function saveLedger(cwd: string, entries: LedgerEntry[]): void {
  const dir = path.join(cwd, ".canagent");
  const target = ledgerPath(cwd);
  const tmp = `${target}.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString("hex")}.tmp`;
  const body = JSON.stringify(entries, null, 1);
  try {
    ensureHiddenDirSync(dir);
    fs.writeFileSync(tmp, body, "utf8");
    fs.renameSync(tmp, target);
  } catch {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    try { fs.writeFileSync(target, body, "utf8"); } catch { /* ledger is best-effort observability — never fatal */ }
  }
}

export function recordSnapshot(cwd: string, hash: string, subject: string, files: string[]): void {
  withLedgerLock(cwd, () => {
    const entries = loadLedger(cwd);
    const n = (entries.length ? entries[entries.length - 1].n : 0) + 1;
    saveLedger(cwd, mergeEntry(entries, { n, hash, subject, files, verdict: null, ts: Date.now() }));
  });
}

export function markVerdict(cwd: string, verdict: "green" | "red" | "fatal"): void {
  withLedgerLock(cwd, () => {
    saveLedger(cwd, markLastVerdict(loadLedger(cwd), verdict));
  });
}
