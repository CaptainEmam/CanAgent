/* ── Phase 1a (refactor plan, session RCA 10/11): ROUND-CONTEXT BUILDER ──
 * Extracted VERBATIM from run() — the per-round prompt-window construction:
 * emergency-window tier, fitToBudget compaction, and the three post-compaction
 * anchors (task state / session files / plan-required note). Zero logic
 * changes: every branch, comment and splice index is the original code.
 * Ownership: this module OWNS prompt-window assembly — new context layers go
 * here, never back into run(). */
import fs from "node:fs";
import path from "node:path";
import type { ChatMessage } from "../providers/openai";
import { estimateMessagesTokens } from "../tokens";

/** Compress one OLD tool-result message deterministically (head + tail +
 * omission marker). Error-bearing tails are preserved — the exit-code line
 * and test summaries live at the END of outputs. */
const TOOL_RESULT_KEEP = 1100; // chars kept for a compressed tool result
export function compressToolMsg(content: string): string {
  if (content.length <= TOOL_RESULT_KEEP * 2) return content;
  const head = content.slice(0, TOOL_RESULT_KEEP);
  const tail = content.slice(-Math.floor(TOOL_RESULT_KEEP / 2));
  const omitted = content.length - TOOL_RESULT_KEEP - Math.floor(TOOL_RESULT_KEEP / 2);
  return head + `\n…(${omitted} chars of this old tool output compressed — re-run the tool if you need it again…)\n` + tail;
}

/** Verbatim from agent.ts (was a private method): orphan tool results are
 *  dropped, tool-call-carrying assistants without results are severed — the
 *  pair-integrity the harmony Jinja template demands. */
export function sanitizeToolPairs(msgs: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "tool") {
      const prev = out[out.length - 1];
      if (!prev || prev.role !== "assistant" || !prev.toolCalls?.length) continue; // orphan → drop
      out.push(m);
      continue;
    }
    if (m.role === "assistant" && m.toolCalls?.length) {
      let j = i + 1;
      const tools: ChatMessage[] = [];
      while (j < msgs.length && msgs[j].role === "tool") { tools.push(msgs[j]); j++; }
      if (tools.length === 0) { out.push({ ...m, toolCalls: undefined }); continue; } // sever gracefully
      out.push(m);
      for (const t of tools) out.push(t);
      // PARTIAL-LOSS REPAIR (final-audit 4 P1): N tool_calls must be answered
      // by N results — the old total-loss-only sanitizer let a partially
      // answered call set through (interrupted round, dup-skip) and the
      // harmony Jinja template 500s on it. Every unanswered call gets an
      // explicit placeholder result. Legacy tool messages without ids fall
      // back to positional repair (only the missing tail is synthesized).
      if (tools.every((t) => t.tool_call_id)) {
        const answered = new Set(tools.map((t) => t.tool_call_id as string));
        for (const call of m.toolCalls) {
          if (answered.has(call.id)) continue;
          out.push({
            role: "tool",
            tool_call_id: call.id,
            content: "[no result recorded for this call — the round was interrupted]",
          });
        }
      } else if (tools.length < m.toolCalls.length) {
        for (const call of m.toolCalls.slice(tools.length)) {
          out.push({
            role: "tool",
            tool_call_id: call.id,
            content: "[no result recorded for this call — the round was interrupted]",
          });
        }
      }
      i = j - 1; // the tool messages were consumed here, in order
      continue;
    }
    out.push(m);
  }
  return out;
}

/** SESSION-FILES RENDER CAP (final audit P2): the sessionFiles Map is
 *  uncapped and was rendered IN FULL into every round's anchor and the
 *  post-compaction note — a 500-file session inflated each prompt. Every
 *  other ledger is capped (goal anchor ≤8, objective ledger ≤20, snapledger
 *  ≤200); keep the NEWEST entries here (Map iteration = insertion order). */
export const SESSION_FILES_RENDER_CAP = 12;
export function renderSessionFiles(sessionFiles: Map<string, "created" | "edited">): string {
  const entries = [...sessionFiles.entries()];
  const kept = entries.slice(-SESSION_FILES_RENDER_CAP);
  const hidden = entries.length - kept.length;
  return (
    kept.map(([f, st]) => `${f} (${st})`).join(", ") +
    (hidden > 0 ? ` … (+${hidden} older session files — use walk/list for the full set)` : "")
  );
}

const CONTRACT_CODE_EXTS = new Set([".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".go", ".rs", ".html", ".htm", ".css"]);
const CONTRACT_TEST_RE = /(?:^|\/)(?:tests?|__tests__|spec)\/|(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.py|[^/]+\.(?:test|spec)\.[^/]+)$/i;
export const SESSION_CONTRACT_MAP_MAX_CHARS = 1200;

/** Deep RCA Phase 2: build a compact, live API/symbol map of the non-test source
 *  files created/edited in this session directly from disk. Rides inside the
 *  KV-cache-safe tail anchor so the agent NEVER loses track of exact class names,
 *  method signatures, or exported functions across long runs or compactions. */
export function buildSessionContractMap(
  sessionFiles: Map<string, "created" | "edited">,
  cwd: string,
): string {
  if (!sessionFiles || sessionFiles.size === 0 || !cwd) return "";
  const root = path.resolve(cwd);
  const candidates = [...sessionFiles.keys()].slice(-12).reverse(); // newest first
  const lines: string[] = [];
  let used = 0;

  for (const raw of candidates) {
    if (lines.length >= 8) break;
    const abs = path.isAbsolute(raw) ? raw : path.resolve(root, raw);
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..") || CONTRACT_TEST_RE.test(rel)) continue;
    if (!CONTRACT_CODE_EXTS.has(path.extname(rel).toLowerCase())) continue;
    let src = "";
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size === 0 || st.size > 128 * 1024) continue;
      src = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const outline = extractCompactOutline(src, rel);
    if (!outline) continue;
    const clipped = outline.length > 260 ? outline.slice(0, 259) + "…" : outline;
    const entry = `- ${rel}: ${clipped}`;
    if (used + entry.length + 1 > SESSION_CONTRACT_MAP_MAX_CHARS) break;
    lines.push(entry);
    used += entry.length + 1;
  }

  if (!lines.length) return "";
  return (
    "WORKSPACE API CONTRACTS (live definitions on disk — match these exact names/signatures):\n" +
    lines.join("\n")
  );
}

export interface TaskStateLike {
  objective: string;
  files: string;
  nextStep: string;
  openIssue: string;
}

export interface RoundBaseOpts {
  history: ChatMessage[];
  /** emergency-window tier active (run() flips it after repeated dead rounds) */
  emergencyWindow: boolean;
  /** real tool calls executed so far this turn (drives the plan-required note) */
  turnToolCalls: number;
  /** session-created files: path → "created" | "edited" (compaction anchor) */
  sessionFiles: Map<string, "created" | "edited">;
  /** the model's own plan state (null → plan-required note once tools ran) */
  taskState: TaskStateLike | null;
  /** pre-rendered task-state anchor string (agent.taskStateAnchor()) */
  anchor: string;
  /** effective token budget for this round (agent.tokenBudget()) */
  tokenBudget: number;
  /** fitToBudget stays agent-owned (ledger/compaction state lives there) */
  fitToBudget: (history: ChatMessage[], budget: number) => Promise<ChatMessage[]>;
}

/** Extract a compact, language-agnostic API outline (classes, methods, functions,
 *  exports) from a source file so compressing old `write` tool payloads never
 *  causes API amnesia (e.g. hallucinating wrong class/function names when
 *  writing tests or sibling modules later in the session). Returns "" for files
 *  with no declarations so non-code/flat files keep the minimal stub. */
export const WRITE_OUTLINE_MAX_CHARS = 480;
export function extractCompactOutline(source: string, filePath?: string): string {
  if (!source || source.length < 40) return "";
  const ext = filePath ? path.extname(filePath).toLowerCase() : "";
  const trimmedHead = source.slice(0, 200).trimStart();

  // HTML contract outline: preserve DOM IDs & primary classes so sibling JS/CSS
  // never hallucinate mismatched camelCase vs kebab-case IDs or BEM classes.
  if (ext === ".html" || ext === ".htm" || /^<!doctype\s+html\b|^<html[\s>]/i.test(trimmedHead)) {
    const ids: string[] = [];
    const seenIds = new Set<string>();
    for (const m of source.matchAll(/\bid\s*=\s*["']([^"'\s]+)["']/gi)) {
      if (!seenIds.has(m[1])) {
        seenIds.add(m[1]);
        ids.push("#" + m[1]);
        if (ids.length >= 20) break;
      }
    }
    const classes: string[] = [];
    const seenCls = new Set<string>();
    for (const m of source.matchAll(/\bclass\s*=\s*["']([^"']+)["']/gi)) {
      for (const c of m[1].split(/\s+/)) {
        if (c && !seenCls.has(c)) {
          seenCls.add(c);
          classes.push("." + c);
          if (classes.length >= 16) break;
        }
      }
      if (classes.length >= 16) break;
    }
    const parts: string[] = [];
    if (ids.length) parts.push(`ids: ${ids.join(", ")}`);
    if (classes.length) parts.push(`classes: ${classes.join(", ")}`);
    if (!parts.length) return "";
    const joined = parts.join("; ");
    return joined.length > WRITE_OUTLINE_MAX_CHARS ? joined.slice(0, WRITE_OUTLINE_MAX_CHARS - 1) + "…" : joined;
  }

  // CSS contract outline: preserve theme selectors & primary class selectors
  if (ext === ".css") {
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "");
    const sels: string[] = [];
    const seenSel = new Set<string>();
    for (const m of stripped.matchAll(/(\[data-theme=["'][^"']+["']\]|\.(?:dark-mode|light-mode|dark)\b)/g)) {
      if (!seenSel.has(m[1])) {
        seenSel.add(m[1]);
        sels.push(m[1]);
      }
    }
    for (const m of stripped.matchAll(/(?:^|[},;\s])(\.[A-Za-z_][A-Za-z0-9_-]*)(?=[\s{,:>+~\[])/gm)) {
      if (!seenSel.has(m[1])) {
        seenSel.add(m[1]);
        sels.push(m[1]);
        if (sels.length >= 24) break;
      }
    }
    if (!sels.length) return "";
    const joined = `selectors: ${sels.join(", ")}`;
    return joined.length > WRITE_OUTLINE_MAX_CHARS ? joined.slice(0, WRITE_OUTLINE_MAX_CHARS - 1) + "…" : joined;
  }

  const lines = source.split(/\r?\n/);
  const entries: string[] = [];
  let curClass: { name: string; methods: string[] } | null = null;
  const flushClass = () => {
    if (!curClass) return;
    const mList = curClass.methods.length ? `(${curClass.methods.slice(0, 12).join(", ")}${curClass.methods.length > 12 ? ", …" : ""})` : "";
    entries.push(`class ${curClass.name}${mList}`);
    curClass = null;
  };
  for (const rawLine of lines) {
    // Python top-level class / def and class methods
    const pyClass = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(rawLine);
    if (pyClass) {
      flushClass();
      curClass = { name: pyClass[1], methods: [] };
      continue;
    }
    const pyMethod = /^[ \t]{2,8}(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/.exec(rawLine);
    if (pyMethod && curClass) {
      const mName = pyMethod[1];
      if (!mName.startsWith("_") || mName === "__init__" || mName === "__call__") {
        const params = pyMethod[2]
          .split(",")
          .map((p) => p.trim().split(/[=:]/)[0].trim())
          .filter((p) => p && p !== "self" && p !== "cls");
        curClass.methods.push(params.length ? `${mName}(${params.slice(0, 4).join(",")})` : mName);
      }
      continue;
    }
    const pyDef = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/.exec(rawLine);
    if (pyDef) {
      flushClass();
      const params = pyDef[2]
        .split(",")
        .map((p) => p.trim().split(/[=:]/)[0].trim())
        .filter(Boolean);
      entries.push(`def ${pyDef[1]}(${params.slice(0, 5).join(", ")})`);
      continue;
    }
    // JS/TS top-level declarations (including const arrays/objects/IIFEs & window exports)
    const jsDecl = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:class|function|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(rawLine);
    if (jsDecl) {
      flushClass();
      const kind = /\b(class|function|interface|type)\b/.exec(rawLine)?.[1] ?? "fn";
      entries.push(`${kind} ${jsDecl[1]}`);
      continue;
    }
    const jsConst = /^(?:export\s+)?(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:\[|\{|\(|function\b|async\b|new\b)/.exec(rawLine);
    if (jsConst) {
      flushClass();
      entries.push(`${jsConst[1]} ${jsConst[2]}`);
      continue;
    }
    const winExp = /^[ \t]*window\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=/.exec(rawLine);
    if (winExp) {
      flushClass();
      entries.push(`window.${winExp[1]}`);
      continue;
    }
    // Go / Rust top-level declarations
    const goRust = /^(?:pub\s+)?(?:async\s+)?(?:func|fn|struct|enum|trait)\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)/.exec(rawLine);
    if (goRust) {
      flushClass();
      entries.push(goRust[0].replace(/\s+/g, " ").trim());
      continue;
    }
  }
  flushClass();
  // Capture IIFE module return keys (e.g. `const UI = (() => { ... return { renderBookCard, ... }; })();`)
  if (entries.some((e) => /^const\s+[A-Z]/.test(e))) {
    const retMatch = /\breturn\s*\{([^}]{1,600})\}\s*;?\s*\}\s*\)\s*\(\s*\)/.exec(source);
    if (retMatch) {
      const keys = [...retMatch[1].matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::|,|$)/g)]
        .map((m) => m[1])
        .filter((k, idx, arr) => arr.indexOf(k) === idx)
        .slice(0, 12);
      if (keys.length) entries.push(`exports{${keys.join(", ")}}`);
    }
  }
  if (!entries.length) return "";
  let out = "";
  for (const e of entries) {
    const next = out ? `${out}; ${e}` : e;
    if (next.length > WRITE_OUTLINE_MAX_CHARS) {
      if (!out) out = e.slice(0, WRITE_OUTLINE_MAX_CHARS - 1) + "…";
      else out += "; …";
      break;
    }
    out = next;
  }
  return out;
}

/** Compress oversized `write` tool-call `args.content` in older assistant
 *  messages (request-time projection only — never mutates history on disk).
 *  Session 88 RCA: 29 KB of created files stayed verbatim in toolCalls across
 *  all 37 subsequent rounds, burning ~290k redundant input tokens. Keep the
 *  latest round (`i >= msgs.length - 2`) verbatim so immediate self-review
 *  still sees exact written code, and only compress writes whose paired tool
 *  result confirmed disk persistence (`Created`/`Overwrote`). Preserve a
 *  compact AST/signature outline so later tests/modules never hallucinate
 *  wrong class or method names. */
export const OLD_WRITE_COMPRESS_THRESHOLD = 2000;
export function compressOldWriteCalls(msgs: ChatMessage[]): ChatMessage[] {
  if (msgs.length <= 2) return msgs;
  let changed = false;
  const out = msgs.slice();
  const cutoff = msgs.length - 2;
  for (let i = 0; i < cutoff; i++) {
    const m = out[i];
    if (m.role !== "assistant" || !m.toolCalls?.length) continue;
    const hasLargeWrite = m.toolCalls.some(
      (tc) =>
        tc.name === "write" &&
        typeof tc.args?.content === "string" &&
        tc.args.content.length > OLD_WRITE_COMPRESS_THRESHOLD,
    );
    if (!hasLargeWrite) continue;
    // Collect paired tool results right after this assistant turn
    const resultById = new Map<string, string>();
    const positionalResults: string[] = [];
    for (let j = i + 1; j < out.length && out[j].role === "tool"; j++) {
      const tm = out[j];
      if (tm.tool_call_id) resultById.set(tm.tool_call_id, tm.content);
      positionalResults.push(tm.content);
    }
    let msgChanged = false;
    const nextCalls = m.toolCalls.map((tc, idx) => {
      if (
        tc.name !== "write" ||
        typeof tc.args?.content !== "string" ||
        tc.args.content.length <= OLD_WRITE_COMPRESS_THRESHOLD
      ) {
        return tc;
      }
      const resText = resultById.get(tc.id) ?? positionalResults[idx] ?? "";
      const landed =
        (/(?:^|\n)(?:Created|Overwrote)\s/.test(resText) || resText.includes("Created ") || resText.includes("Overwrote ")) &&
        !/(?:^|\n)ERROR:/.test(resText);
      if (!landed) return tc;
      const raw = tc.args.content;
      const lines = raw.split(/\r?\n/).length;
      const kb = (raw.length / 1024).toFixed(1);
      const targetPath = typeof tc.args.path === "string" ? tc.args.path : "file";
      const outline = extractCompactOutline(raw, targetPath);
      const stub = `[omitted from older turn: saved ${lines}L (${kb} KB) to ${targetPath} — DO NOT copy this notice into write()]`;
      msgChanged = true;
      return {
        ...tc,
        args: {
          ...tc.args,
          content: outline ? `${stub}\n[API outline: ${outline}]` : stub,
        },
      };
    });
    if (msgChanged) {
      out[i] = { ...m, toolCalls: nextCalls };
      changed = true;
    }
  }
  return changed ? out : msgs;
}

/** Attach a dynamic per-round anchor without invalidating the KV-cache prefix.
 *  When `base` already ends with a `tool` or `user` message (standard multi-round
 *  flow), append the anchor onto a shallow clone of that tail message so
 *  messages `0..N-2` remain 100% byte-identical across rounds (preserving ~95%+
 *  KV cache on llama.cpp/vLLM/cloud and avoiding consecutive user roles or
 *  tool→user Jinja errors). When `base` has only a system message (or ends with
 *  an assistant message), fall back to splicing right under the system prompt. */
function attachDynamicAnchor(base: ChatMessage[], note: string): void {
  const last = base[base.length - 1];
  if (base.length > 1 && last && (last.role === "tool" || last.role === "user")) {
    base[base.length - 1] = { ...last, content: last.content + "\n\n" + note };
    return;
  }
  base.splice(base[0]?.role === "system" ? 1 : 0, 0, { role: "user", content: note });
}

export const OLD_PYRUN_COMPRESS_THRESHOLD = 2000;
export const OLD_READ_DEDUP_THRESHOLD = 600;
export const OLD_BASH_OUTPUT_COMPRESS_THRESHOLD = 2500;

function readCallKey(args: Record<string, unknown> | undefined): string | null {
  if (!args || typeof args.path !== "string" || !args.path.trim()) return null;
  const p = args.path.replace(/\\/g, "/").replace(/^\.\//, "").trim().toLowerCase();
  const off = args.offset !== undefined && args.offset !== null ? String(args.offset) : "";
  const lim = args.limit !== undefined && args.limit !== null ? String(args.limit) : "";
  return `${p}|${off}|${lim}`;
}

/** Package 11 (80m Long-Session RCA — 5.46M input tokens / 98s rounds):
 *  Non-destructive wire-time context hygiene for long sessions (e.g. 65K ctx):
 *   1) Superseded `read` deduplication: when the exact same (path, offset, limit)
 *      was read again later, compress earlier `>600`-char read results outside the
 *      recent tail (last 6 messages) to a 1-line pointer — cuts 10× repeated file
 *      reads without losing the latest copy or mutating `history`.
 *   2) Old oversized `pyrun` code payloads (`>2KB`, outside last 6 messages):
 *      compress inline code strings (e.g. 16× repeated 3KB scripts) just like
 *      `compressOldWriteCalls`.
 *   3) Old oversized `bash`/`pyrun` outputs (`>2.5KB`, older than last 10 msgs):
 *      preserve head (350 chars) + tail (450 chars) so error summary & exit code
 *      stay visible while reclaiming thousands of stale pytest traceback tokens. */
export function compressOldContextBloat(msgs: ChatMessage[]): ChatMessage[] {
  if (msgs.length <= 6) return msgs;
  const recentCutoff = msgs.length - 6;
  const bashOutCutoff = Math.max(0, msgs.length - 10);

  // Pass 1: find the LATEST assistant index for each (path, offset, limit) read
  const latestReadByKey = new Map<string, number>();
  const toolKindByCallId = new Map<string, { name: string; readKey: string | null; pathLabel: string; asstIdx: number }>();

  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role !== "assistant" || !m.toolCalls?.length) continue;
    for (const tc of m.toolCalls) {
      const rk = tc.name === "read" ? readCallKey(tc.args) : null;
      if (rk) latestReadByKey.set(rk, i);
      if (tc.id) {
        toolKindByCallId.set(tc.id, {
          name: tc.name,
          readKey: rk,
          pathLabel: typeof tc.args?.path === "string" ? tc.args.path : "file",
          asstIdx: i,
        });
      }
    }
  }

  let changed = false;
  const out = msgs.slice();

  for (let i = 0; i < recentCutoff; i++) {
    const m = out[i];

    // Rule 2: compress old oversized `pyrun` call arguments (>2KB)
    if (m.role === "assistant" && m.toolCalls?.length) {
      const hasBigPyrun = m.toolCalls.some(
        (tc) => tc.name === "pyrun" && typeof tc.args?.code === "string" && tc.args.code.length > OLD_PYRUN_COMPRESS_THRESHOLD,
      );
      if (hasBigPyrun) {
        const nextCalls = m.toolCalls.map((tc) => {
          if (tc.name !== "pyrun" || typeof tc.args?.code !== "string" || tc.args.code.length <= OLD_PYRUN_COMPRESS_THRESHOLD) {
            return tc;
          }
          const raw = tc.args.code;
          const lines = raw.split(/\r?\n/).length;
          const kb = (raw.length / 1024).toFixed(1);
          return {
            ...tc,
            args: {
              ...tc.args,
              code: `[older pyrun script (${lines} lines, ${kb} KB) — omitted from older turn to save context]`,
            },
          };
        });
        out[i] = { ...m, toolCalls: nextCalls };
        changed = true;
      }
      continue;
    }

    // Rule 1 & Rule 3: compress superseded `read` results & stale huge `bash`/`pyrun` outputs
    if (m.role === "tool" && typeof m.content === "string") {
      const info = m.tool_call_id ? toolKindByCallId.get(m.tool_call_id) : undefined;
      if (
        info &&
        info.name === "read" &&
        info.readKey &&
        (latestReadByKey.get(info.readKey) ?? -1) > info.asstIdx &&
        m.content.length > OLD_READ_DEDUP_THRESHOLD
      ) {
        out[i] = {
          ...m,
          content: `[superseded read of ${info.pathLabel} (${m.content.length} chars) — a newer read of this same file appears later in the conversation]`,
        };
        changed = true;
        continue;
      }
      const isBashOrPyrunResult =
        (info && (info.name === "bash" || info.name === "pyrun")) ||
        m.content.startsWith('<mresult tool="bash">') ||
        m.content.startsWith('<mresult tool="pyrun">');
      if (i < bashOutCutoff && isBashOrPyrunResult && m.content.length > OLD_BASH_OUTPUT_COMPRESS_THRESHOLD) {
        const head = m.content.slice(0, 350);
        const tail = m.content.slice(-450);
        const omitted = m.content.length - head.length - tail.length;
        if (omitted > 400) {
          out[i] = {
            ...m,
            content: `${head}\n…(${omitted} chars omitted from older command output)…\n${tail}`,
          };
          changed = true;
        }
      }
    }
  }

  return changed ? out : msgs;
}

/** Only trigger wire-time compression of old `write`/`read`/`bash` payloads
 *  once raw history exceeds this fraction of `tokenBudget` (88%). Keeping the
 *  trigger near compaction avoids the double KV-cache wipe (once at 65% and
 *  again at 100%) on llama.cpp while still shrinking fat write payloads before
 *  hard history compaction has to drop messages. */
export const WIRE_COMPRESS_TRIGGER_RATIO = 0.88;

/** Build the per-round prompt window: emergency-window tier, fitToBudget
 *  compaction (with budget-gated wire-time compression of old oversized `write`
 *  payloads, superseded `read` duplicates, and stale oversized `bash`/`pyrun`
 *  bloat), then KV-cache-safe dynamic anchor attachment. */
export async function buildRoundBase(opts: RoundBaseOpts): Promise<ChatMessage[]> {
  const { history, emergencyWindow, turnToolCalls, sessionFiles, taskState, anchor, tokenBudget, fitToBudget } = opts;
  const rawTokens = estimateMessagesTokens(history);
  const shouldWireCompress =
    emergencyWindow || (tokenBudget > 0 && rawTokens > Math.floor(tokenBudget * WIRE_COMPRESS_TRIGGER_RATIO));
  const projectedHistory = shouldWireCompress
    ? compressOldContextBloat(compressOldWriteCalls(history))
    : history;
  const base = (() => {
    if (!emergencyWindow) return null;
    const sys = projectedHistory.filter((m) => m.role === "system");
    const rest2 = projectedHistory.filter((m) => m.role !== "system");
    const firstTask = rest2.find((m) => m.role === "user" && !m.content.startsWith("<mresult") && !m.content.startsWith("["));
    const tail = sanitizeToolPairs(rest2.slice(-4)).map((m) =>
      m.role === "tool" || (m.role === "user" && m.content.startsWith("<mresult"))
        ? { ...m, content: compressToolMsg(m.content) }
        : m,
    );
    return [...sys, ...(firstTask && !tail.includes(firstTask) ? [firstTask] : []), ...tail];
  })() ?? sanitizeToolPairs(await fitToBudget(projectedHistory, tokenBudget));
  // TASK STATE ANCHOR (ROADMAP 1.1 + KV-cache hygiene RCA 2026-11-30):
  // attached at the tail of the latest tool/user message so the entire
  // prefix `0..N-2` stays byte-identical across status flips, AND the model
  // sees its latest state right at generation time.
  if (anchor) {
    attachDynamicAnchor(base, anchor);
  } else if (sessionFiles.size > 0 && base.length < history.length) {
    // Even if the model hasn't called `plan` yet, never let compaction
    // erase its knowledge of which files it already created in this session.
    attachDynamicAnchor(
      base,
      "[SESSION FILES ON DISK — already created/edited in this session; do NOT recreate them from scratch]\n" +
        renderSessionFiles(sessionFiles),
    );
  }
  // PLAN COMPLIANCE (live 31/10: gpt-oss charged into fixes and ignored
  // the plan-first instruction): a short standing note until the model
  // records its state ONCE. Vanishes the moment the plan tool fires.
  if (!taskState && turnToolCalls > 0) {
    attachDynamicAnchor(
      base,
      "[plan required] You have executed tool calls but recorded NO task state. Call the plan tool THIS round " +
        "(objective / per-file statuses / next step / open issue), then continue working. The state is what keeps you oriented after compaction.",
    );
  }
  return base;
}

/** Round-start token estimate (verbatim: run() assigned this right after
 *  building the base window). */
export function estimateRoundTokens(base: ChatMessage[]): number {
  return estimateMessagesTokens(base);
}
