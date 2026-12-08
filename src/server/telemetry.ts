/* ROADMAP 2.2 — Telemetry recorder: one append-only JSONL per chat turn.
 * Pure module: no HTTP, no agent imports. server.ts drives it from the
 * /api/chat handler; .test/telemetry.test.cjs drives it directly.
 *
 * Streaming artifacts (start/final/assistant-delta/thinking-delta/
 * assistant-message) are deliberately skipped — the round's final
 * assistant-round{text,thinking} carries the aggregate. tool-start args are
 * truncated so a write of a large file cannot bloat the log. */
"use strict";

import * as fs from "node:fs";
import * as path from "node:path";
import { ensureHiddenDirSync } from "../util/hiddenDir";

export interface TurnEndSummary {
  file: string;
  startedAt: string;
  wallMs: number | null;
  rounds: number;
  tools: number;
  errors: number;
  warns: number;
  steers: number;
  /** STRUCTURED REFLECTION (ADR-003 gap #2): how often the churn verdict
   *  armed the analysis gate this turn. */
  reflections: number;
  outcome: string | null;
  stopped: boolean | null;
  session: string | null;
  /** WASTE LEDGER (T8, session RCA 06/11): counters for the three observed
   *  time sinks — empty model rounds (reasoning ate the budget), guard
   *  interventions (diagnostic-first pauses / redirects), and truncated tool
   *  outputs. The improvement metric: a healthy turn has all three at 0. */
  waste: { emptyRounds: number; guardPauses: number; truncated: number };
}

const TELEMETRY_DIR = path.join(".sessions", ".telemetry");
const SKIP_TYPES = new Set(["start", "final", "assistant-delta", "thinking-delta", "tool-stream-diff", "assistant-message"]);
const ARGS_MAX = 800; // tool-start args cap (a write's file content can be huge)
const TASK_MAX = 2000;

export function telemetryDir(cwd: string): string {
  return path.join(cwd, TELEMETRY_DIR);
}

// Same family as safeSessionName (server.ts): explicit shape, no traversal.
export function safeTurnName(name: string): boolean {
  return typeof name === "string" && /^turn-[\w\-.]+\.jsonl$/.test(name) && !name.includes("..");
}

export function stampName(now: Date): string {
  return `turn-${now.toISOString().replace(/[:.]/g, "-")}.jsonl`;
}

// Pure: does this SSE event belong in the durable log?
export function shouldRecord(ev: { type?: unknown }): boolean {
  return typeof ev?.type === "string" && !SKIP_TYPES.has(ev.type as string);
}

// Pure: redact common API key / token patterns and truncate bulky payloads (tool-start args) for the log.
// final-audit 4 P2: two gaps closed — (1) URL-embedded credentials
// (postgres://user:pw@host/db — the DATABASE_URL family rode verbatim),
// (2) unquoted env-style lines (SMTP_PASS=hunter2) for the SAME sensitive-key
// family the read tool's .env redaction uses (plus credential/auth/token
// spellings; the quoted key-value rule stays for JSON/bodies).
export function redactSecrets(s: string): string {
  if (!s) return s;
  return s
    .replace(/\b(sk-[a-zA-Z0-9_-]{16,}|nvapi-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})\b/g, "[REDACTED]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[REDACTED]")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\/\s:@'"]{1,128}:[^\/\s@'"]{1,128})@/g, "$1[REDACTED]@")
    .replace(/(["']?(?:api[_-]?key|secret|password|passwd|pwd|passphrase|access[_-]?token|auth[_-]?token|token|authorization|credentials?|private[_-]?key)["']?\s*[:=]\s*["'])([^"'\r\n]{6,})(["'])/gi, "$1[REDACTED]$3")
    .replace(/^(\s*(?:export\s+)?[A-Za-z_0-9]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD|CREDENTIAL|AUTH)[A-Za-z_0-9]*\s*=\s*)\S.*$/gim, "$1[REDACTED]");
}

// Pure: truncate bulky payloads (tool-start args) for the log — PER FIELD
// (item: bench 0 / 2026-11-13). Only the BULK fields (content / oldString /
// newString) are capped; path and every short field stay COMPLETE. The old
// whole-JSON cap destroyed `path` on big writes (the offline oscillation
// detector lost file attribution — historical hello.py session).
const BULK_FIELDS = new Set(["content", "oldString", "newString"]);
const BULK_FIELD_MAX = 400;

/** NESTED REDACTION (final audit P2, 2026-11-15): any value reaching the
 *  durable log — strings redacted in place; objects/arrays redacted via
 *  their stringified form (the `cat .env` output inside tool-done
 *  meta.outputPreview used to pass through untouched). */
export function redactValue(v: unknown): unknown {
  if (typeof v === "string") return redactSecrets(v);
  if (Array.isArray(v)) return v.map(redactValue);
  if (v && typeof v === "object") {
    try {
      return JSON.parse(redactSecrets(JSON.stringify(v) ?? ""));
    } catch {
      return v;
    }
  }
  return v;
}

export function sanitizeEvent(ev: Record<string, unknown>): Record<string, unknown> {
  if (ev.type !== "tool-start" || ev.args === undefined) return ev;
  if (ev.args && typeof ev.args === "object" && !Array.isArray(ev.args)) {
    const out: Record<string, unknown> = {};
    let truncated = false;
    for (const [k, v] of Object.entries(ev.args as Record<string, unknown>)) {
      if (typeof v === "string") {
        const red = redactSecrets(v);
        const cap = BULK_FIELDS.has(k) ? BULK_FIELD_MAX : ARGS_MAX;
        if (red.length > cap) {
          out[k] = red.slice(0, cap);
          truncated = true;
        } else out[k] = red;
      } else {
        try {
          out[k] = JSON.parse(redactSecrets(JSON.stringify(v) ?? ""));
        } catch {
          out[k] = v;
        }
      }
    }
    return truncated ? { ...ev, args: out, argsTruncated: true } : { ...ev, args: out };
  }
  let raw: string;
  try {
    raw = JSON.stringify(ev.args) ?? "";
  } catch {
    raw = String(ev.args);
  }
  const args = redactSecrets(raw);
  if (args.length <= ARGS_MAX) {
    if (args === raw) return ev;
    try {
      return { ...ev, args: JSON.parse(args) };
    } catch {
      return { ...ev, args };
    }
  }
  return { ...ev, args: args.slice(0, ARGS_MAX), argsTruncated: true };
}

export interface TurnRecorder {
  file: string;
  startedAt: string;
  record(ev: Record<string, unknown>): void;
  endTurn(sessionFile: string | null): TurnEndSummary;
}

export function createTurnRecorder(cwd: string, task: string, now: Date = new Date()): TurnRecorder {
  const dir = telemetryDir(cwd);
  ensureHiddenDirSync(dir);
  const file = stampName(now);
  const startedAt = now.toISOString();
  const t0 = now.getTime();
  const counters = { rounds: 0, tools: 0, errors: 0, warns: 0, steers: 0, reflections: 0 };
  const waste = { emptyRounds: 0, guardPauses: 0, truncated: 0 };
  let outcome: string | null = null;
  let stopped: boolean | null = null;
  let open = true;

  // FULL-FIELD REDACTION (deep dive 2026-11-15): sanitizeEvent covered only
  // tool-start args — task text, warn/tool-error messages and assistant text
  // landed UNREDACTED. Every top-level string value passes redactSecrets
  // now. NESTED REDACTION (final audit P2, 2026-11-15): sanitizeEvent handles
  // ONLY tool-start — a tool-done event's nested meta.outputPreview (the raw
  // bash output tail, exactly where `cat .env` output lands) passed through
  // `write` untouched, because only top-level strings were redacted. Nested
  // objects are redacted via their stringified form, same as sanitizeEvent.
  const write = (obj: Record<string, unknown>) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      clean[k] = redactValue(v);
    }
    fs.appendFileSync(path.join(dir, file), JSON.stringify(clean) + "\n", "utf8");
  };

  write({ type: "turn-meta", ts: 0, startedAt, workspace: cwd, task: redactSecrets(String(task ?? "")).slice(0, TASK_MAX) });

  return {
    file,
    startedAt,
    record(ev) {
      if (!open || !shouldRecord(ev)) return;
      if (ev.type === "round-start") counters.rounds++;
      else if (ev.type === "tool-start") counters.tools++;
      else if (ev.type === "tool-error") counters.errors++;
      else if (ev.type === "warn") {
        counters.warns++;
        // WASTE LEDGER: classify the warn text into the three observed sinks
        const msg = typeof ev.msg === "string" ? ev.msg : "";
        if (/empty model reply|empty reply to a direct question|generation cap cut/.test(msg)) waste.emptyRounds++;
        else if (/diagnostic-first feedback|strategy redirect|cross-file|CHURN|command loop|churn/i.test(msg)) waste.guardPauses++;
        else if (/truncated/i.test(msg)) waste.truncated++;
      } else if (ev.type === "steer") counters.steers++;
      else if (ev.type === "reflection-triggered") counters.reflections++;
      else if (ev.type === "done") {
        outcome = typeof ev.outcome === "string" ? ev.outcome : null;
        stopped = ev.stopped === true;
      }
      write({ ts: Date.now() - t0, ...sanitizeEvent(ev) });
    },
    endTurn(sessionFile) {
      if (!open) throw new Error("turn already ended");
      open = false;
      const wallMs = Date.now() - t0;
      const summary: TurnEndSummary = {
        file,
        startedAt,
        wallMs,
        rounds: counters.rounds,
        tools: counters.tools,
        errors: counters.errors,
        warns: counters.warns,
        steers: counters.steers,
        reflections: counters.reflections,
        outcome,
        stopped,
        session: sessionFile ?? null,
        waste: { ...waste },
      };
      write({ type: "turn-end", ts: wallMs, ...summary });
      return summary;
    },
  };
}

function readLastLine(file: string): string | null {
  let data: string;
  try {
    data = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const lines = data.split("\n").filter((l) => l.trim().length > 0);
  return lines.length ? lines[lines.length - 1] : null;
}

export function listTurns(cwd: string, limit = 200): TurnEndSummary[] {
  const dir = telemetryDir(cwd);
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const out: TurnEndSummary[] = [];
  for (const f of files) {
    const full = path.join(dir, f);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    let base: Partial<TurnEndSummary> = {};
    try {
      const last = JSON.parse(readLastLine(full) ?? "{}");
      if (last.type === "turn-end") base = last;
    } catch {
      /* corrupt last line — still listed as incomplete */
    }
    out.push({
      file: f,
      startedAt: base.startedAt ?? new Date(mtimeMs).toISOString(),
      wallMs: base.wallMs ?? null,
      rounds: base.rounds ?? 0,
      tools: base.tools ?? 0,
      errors: base.errors ?? 0,
      warns: base.warns ?? 0,
      steers: base.steers ?? 0,
      reflections: base.reflections ?? 0,
      outcome: base.outcome ?? "incomplete",
      stopped: base.stopped ?? null,
      session: base.session ?? null,
      waste: {
        emptyRounds: base.waste?.emptyRounds ?? 0,
        guardPauses: base.waste?.guardPauses ?? 0,
        truncated: base.waste?.truncated ?? 0,
      },
    });
  }
  return out.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).slice(0, limit);
}

export function readTurn(cwd: string, file: string): Array<Record<string, unknown>> {
  if (!safeTurnName(file)) return [];
  const full = path.join(telemetryDir(cwd), file);
  let data: string;
  try {
    data = fs.readFileSync(full, "utf8");
  } catch {
    return [];
  }
  const out: Array<Record<string, unknown>> = [];
  for (const line of data.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* skip corrupt line */
    }
  }
  return out;
}
