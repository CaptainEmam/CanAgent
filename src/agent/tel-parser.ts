/**
 * Pure tool-call text recovery, protocol cleanup, and tool-classification helpers.
 * Extracted from agent.ts in Phase 3 to keep the core Agent facade lean and testable.
 */
import { extractGemmaToolCalls } from "../gemma";
import type { NativeToolCall } from "../providers/openai";
import { INSTALL_CMD_RE } from "./evidence";
import { THROWAWAY_SCAFFOLD_RE } from "./verification-ledger";
import type { ParsedToolCall } from "./toolparse";

/** Pure, ungated read-only tools safe to run concurrently via Promise.all
 *  when the model batches multiple independent reads/searches in one round.
 *  Results, roundOutputs, and UI events are flushed strictly in original call
 *  order so native tool_call_id alignment and UI card pairing never drift. */
export const PARALLEL_READONLY_TOOLS = new Set([
  "read",
  "list",
  "walk",
  "grep",
  "glob",
  "ast_read",
  "diagnostics",
  "find_symbol",
  "find_references",
  "git_status",
  "git_diff",
  "git_log",
  "pdf_info",
  "pdf_extract_text",
  "xlsx_info",
  "xlsx_read",
  "docx_extract_text",
]);

export const PARALLEL_READ_CONCURRENCY = 8;

/** Mutating tools strictly disabled in Plan Mode (read-only).
 *  Shared between native `toolSchemas()` (so the model never sees write/edit
 *  in its tool list during Plan Mode) and `execToolCall()`'s runtime gate. */
export const PLAN_MODE_BLOCKED_TOOLS = new Set([
  "write",
  "edit",
  "process",
  "pyrun",
  "spawn_workers",
  "browser_click",
  "browser_type",
  "browser_key",
  "browser_scroll",
  "computer_click",
  "computer_type",
  "computer_key",
  "computer_scroll",
]);

/** Detect mutating or file-writing shell commands so Plan Mode (read-only)
 *  blocks `type nul > index.html`, `echo ... > file`, `del`, `rm`, `mkdir`,
 *  `git commit`, `pip install`, or inline Python/Node file writes before any
 *  disk modification can occur, while still allowing read-only user-approved
 *  inspection commands (e.g. `echo`, `dir`, `git status`). */
export function isPlanModeMutatingBash(cmd: string): boolean {
  const raw = String(cmd ?? "").trim();
  if (!raw) return false;
  if (INSTALL_CMD_RE.test(raw)) return true;
  if (
    /\bopen\s*\([^)]*['"][wax+]/i.test(raw) ||
    /\.write_(?:text|bytes)\s*\(/i.test(raw) ||
    /\bfs\.(?:writeFile|appendFile|rm|unlink|mkdir|rename|copyFile)\w*\s*\(/i.test(raw)
  ) {
    return true;
  }
  const unquoted = raw.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, " ");
  const noSafeRedir = unquoted.replace(/(?:\b[12]\s*)?>>?\s*(?:&\s*[12]\b|nul\b|\/dev\/null\b)/gi, " ");
  if (/(?:^|[^<])>>?/.test(noSafeRedir)) return true;
  if (
    /(?:^|[&|;(]\s*)(?:del|erase|rmdir|rd|rm|mv|move|ren|rename|copy|xcopy|robocopy|mkdir|md|touch|tee|taskkill|set-content|add-content|out-file|new-item|remove-item|move-item|copy-item|clear-content|stop-process)\b/i.test(
      noSafeRedir,
    )
  ) {
    return true;
  }
  if (
    /\bgit\s+(?:add|commit|push|reset|checkout|switch|merge|rebase|cherry-pick|clean|rm|mv|restore|stash\s+(?:drop|pop|apply|clear))\b/i.test(
      noSafeRedir,
    )
  ) {
    return true;
  }
  return false;
}

/** Patterns that mean the model ATTEMPTED a tool call but botched the syntax. */
const MALFORMED_MARKERS: RegExp[] = [
  /<call\s*:/i,
  /<\/?(tool_call|function_call|claim)\b/i,
  /<mtool>(?![\s\S]*<\/mtool>)/,
  /\{[^\n]{0,120}\\"name\\"[^\n]{0,60}\\"(read|write|edit|bash|glob|grep|list|walk|explore)\\"/,
];

export function looksLikeMalformedToolCall(text: string): boolean {
  return MALFORMED_MARKERS.some((re) => re.test(text));
}

/** True for throwaway debug/probe scaffold files (`_debug.py`, `_diag.py`, `_tmp.js`, etc.)
 *  that must never pollute Task Plan completion or multi-file Reviewer scope. */
export function isThrowawayScaffoldPath(rel: string): boolean {
  return Boolean(rel) && THROWAWAY_SCAFFOLD_RE.test(rel);
}

/** Detect plain-text replies where the model explicitly announced its next
 *  imminent tool action ("Let me fix both templates.", "I need to replace...")
 *  but dropped the tool call (0 tool_calls emitted). */
export function looksLikeDroppedActionIntent(text: string): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed || trimmed.length > 600) return false;
  if (/^#{1,3}\s/m.test(trimmed)) return false;
  if (/\b(?:task completed|all tests pass|summary of changes|ready to run|how to run)\b|تم إنجاز|ملخص التعديلات/i.test(trimmed)) {
    return false;
  }
  return /(?:\b(?:let me|i(?:'ll| will| need to|'m going to)|now (?:let me|i(?:'ll| will| need to)))\s+(?:first\s+|now\s+)?(?:fix|edit|update|replace|change|patch|modify|write|create|run|check|read|inspect|verify|test|delete|remove|add)\b|سأقوم بـ?(?:تعديل|إصلاح|تحديث|تشغيل|كتابة)|دعني أ(?:عدّل|صلح|شغّل|كتب)|سأ(?:عدّل|صلح|شغّل|كتب))/i.test(
    trimmed,
  );
}

/** Lift built-in `apply_patch` payloads (`*** Begin Patch ... *** End Patch`)
 *  onto real `write` / `edit` tool calls. */
export function parseApplyPatch(patch: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const flush = (mode: "add" | "update" | null, file: string, addBuf: string[], oldBuf: string[], newBuf: string[]) => {
    if (mode === "add" && file && addBuf.length) calls.push({ name: "write", args: { path: file, content: addBuf.join("\n") } });
    else if (mode === "update" && file && oldBuf.length && oldBuf.join("\n") !== newBuf.join("\n"))
      calls.push({ name: "edit", args: { path: file, oldString: oldBuf.join("\n"), newString: newBuf.join("\n") } });
  };
  let mode: "add" | "update" | null = null;
  let file = "";
  let addBuf: string[] = [];
  let oldBuf: string[] = [];
  let newBuf: string[] = [];
  for (const ln of patch.split(/\r?\n/)) {
    const t = ln.trim();
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^\*\*\* Update File: (.+)$/))) { flush(mode, file, addBuf, oldBuf, newBuf); addBuf = []; oldBuf = []; newBuf = []; mode = "update"; file = m[1].trim(); continue; }
    if ((m = t.match(/^\*\*\* Add File: (.+)$/))) { flush(mode, file, addBuf, oldBuf, newBuf); addBuf = []; oldBuf = []; newBuf = []; mode = "add"; file = m[1].trim(); continue; }
    if (/^\*\*\*/.test(t)) {
      const d = t.match(/^\*\*\* Delete File: (.+)$/);
      if (d) calls.push({ name: "write", args: { path: d[1].trim(), content: "" } });
      flush(mode, file, addBuf, oldBuf, newBuf); addBuf = []; oldBuf = []; newBuf = [];
      continue;
    }
    if (/^@@/.test(t)) {
      if (mode === "update" && file && oldBuf.length && oldBuf.join("\n") !== newBuf.join("\n")) {
        calls.push({ name: "edit", args: { path: file, oldString: oldBuf.join("\n"), newString: newBuf.join("\n") } });
        oldBuf = []; newBuf = [];
      }
      continue;
    }
    if (mode === "add") { if (ln.startsWith("+")) addBuf.push(ln.slice(1)); continue; }
    if (mode === "update") {
      if (ln.startsWith("-")) oldBuf.push(ln.slice(1));
      else if (ln.startsWith("+")) newBuf.push(ln.slice(1));
      continue;
    }
  }
  flush(mode, file, addBuf, oldBuf, newBuf);
  return calls;
}

const NAME_ALIASES: Record<string, string> = {
  search: "grep", find: "grep", search_files: "grep", search_file_contents: "grep",
  cat: "read", view: "read", open: "read", open_file: "read", view_file: "read",
  create: "write", create_file: "write", save: "write", save_file: "write",
  ls: "list", dir: "list", list_dir: "list", list_directory: "list",
  tree: "walk", walk_tree: "walk",
};

/** Tool-name remap used ONLY when it lands on a real tool. */
export function aliasNativeName(name: string): string {
  return NAME_ALIASES[name] ?? name;
}

export const SHELL_FIRST_WORD_RE =
  /^(python3?|py|pip3?|pytest|node|npm|npx|git|cmd|powershell|dir|cd|type|echo|where|tasklist|taskkill|mkdir|rmdir|del|move|copy|xcopy|robocopy|bash|sh)\b/;

export const MANDATORY_VERIFY_RE =
  /\b(?:run|execute|launch|fire)\b[^.!?;\n]{0,60}\b(?:tests?|suite|verification|pytest|verify)\b|\b(?:pytest|npm\s+(?:run\s+)?test|npx\s+(?:jest|vitest)|go\s+test|cargo\s+test|test_chaos|_verify\w*)\b|\b(?:make\s+sure|prove|confirm)\b[^.!?;\n]{0,60}\b(?:tests?|pass(?:es|ing)?|it\s+works)\b|\u0627\u062E\u062A\u0628\u0631|\u0627\u0644\u0627\u062E\u062A\u0628\u0627\u0631\u0627\u062A|\u062A\u062D\u0642\u0642/i;

export const EXEC_VERIFY_ACTION_RE =
  /\b(?:run|execute|launch|start|test|verify|check|inspect|debug|open|click|make\s+(?:a\s+)?(?:dom\s+)?test)\b|(?:شغّل|شغل|نفّذ|نفذ|اختبر|تأكد|تاكد|جرّب|جرب)/i;

export const QUESTION_START_RE =
  /^\s*(?:(?:what|how|why|when|where|who|which|explain|describe|tell\s+me|can\s+you\s+explain|could\s+you\s+explain|is\s+it|are\s+there|do\s+you|does)\b|(?:اشرح|وضّح|وضح|ليه|لماذا|كيف|إزاي|ازاي|ما\s+هو|ما\s+هي|هل)(?=\s|$|[؟?!.,]))/i;

export const TINY_ACK_RE =
  /^\s*(?:hi|hello|hey|ok|okay|k|yes|no|yep|nope|thanks|thank\s+you|thx|a\s+lot|so\s+much|very\s+much|great|cool|good|nice|awesome|perfect|done|got\s+it|sounds\s+good|مرحبا|مرحباً|اهلا|أهلا|أهلاً|السلام\s+عليكم|صباح\s+الخير|مساء\s+الخير|شكرا|شكراً|جزيلا|جزيلاً|تسلم|تمام|حسنا|حسناً|ممتاز|اوك|أوك|ماشي|جميل|حلو|الله\s+ينور)(?:[\s,!.]*(?:hi|hello|hey|ok|okay|k|yes|no|yep|nope|thanks|thank\s+you|thx|a\s+lot|so\s+much|very\s+much|great|cool|good|nice|awesome|perfect|done|got\s+it|sounds\s+good|مرحبا|مرحباً|اهلا|أهلا|أهلاً|شكرا|شكراً|جزيلا|جزيلاً|تسلم|تمام|حسنا|حسناً|ممتاز|اوك|أوك|ماشي|جميل|حلو|الله\s+ينور)){0,3}[!.,\s]*$/i;

/** POSIX python heredoc (`python - <<'PY' … PY`) → the python BODY to execute via pyrun. */
export function pythonHeredocBody(cmd: string): string | null {
  const nl = cmd.indexOf("\n");
  if (nl < 0) return null;
  const first = cmd.slice(0, nl).trim();
  const hd = /^(?:python3?|py)\s+-\s*<<\s*-?\s*'?([A-Za-z_]\w*)'?[ \t]*$/.exec(first);
  if (!hd) return null;
  const bodyLines = cmd.slice(nl + 1).split(/\r?\n/);
  const end = bodyLines.findIndex((l) => l.trim() === hd[1]);
  const body = (end >= 0 ? bodyLines.slice(0, end) : bodyLines).join("\n").trim();
  return body || null;
}

type BareTel = { kind: "bash"; command: string } | { kind: "py"; code: string };

function bareTelPayload(from: string, name: string): BareTel | null {
  let msgAt = from.indexOf("<|message|>");
  if (msgAt < 0) msgAt = from.indexOf("<|message");
  const rest = (msgAt >= 0 ? from.slice(msgAt + "<|message".length) : from).replace(/^\|>/, "");
  const payload = rest.replace(/^(?:\s*code\b)?\s*/, "").split(/<\|/)[0].trim();
  if (!payload) return null;
  const gap = msgAt >= 0 ? from.slice(0, msgAt) : "";
  const firstLine = payload.split(/\r?\n/, 1)[0].trim();
  const heredoc = /^python3?\s+-\s*<<\s*-?\s*'?([A-Za-z_]\w*)'?[ \t]*$/.exec(firstLine);
  if (heredoc && payload.includes("\n")) {
    const delim = heredoc[1];
    const lines = payload.split(/\r?\n/).slice(1);
    const end = lines.findIndex((l) => l.trim() === delim);
    const body = (end >= 0 ? lines.slice(0, end) : lines).join("\n").trim();
    if (body) return { kind: "py", code: body };
  }
  if (!payload.includes("\n")) {
    const dashC = /^python3?\s+-c\s+'([^']*)'\s*$/.exec(payload);
    if (dashC && dashC[1].trim()) return { kind: "py", code: dashC[1] };
  }
  if (!payload.includes("\n")) {
    const semicolonCompound = /^(?:import|from)\b[^;]*;/.test(payload);
    const oneLineImport = /^import\s+[\w.]+(?:\s*,\s*[\w.]+)?$/.test(payload);
    const oneLinePrint = /^print\s*\([^)]*\)\s*$/.test(payload);
    const oneLineAssign = /^[A-Za-z_][\w.]*\s*=[^=]/.test(payload);
    const strongPy1 =
      /^(?:import\b|from\b|print\s*\(|def\b|class\b|try\b|except\b|with\b|(?:sys|os)\.[a-z])/i.test(payload);
    if (strongPy1 && !semicolonCompound && !oneLineImport && !oneLinePrint && !oneLineAssign) return null;
  }
  const strongPy =
    /^(?:import\b|from\b|print\s*\(|def\b|class\b|try\b|except\b|with\b|(?:sys|os)\.[a-z])/i.test(payload);
  if (strongPy) return { kind: "py", code: payload };
  const shellIntent = /bash|shell|exec|container/i.test(`${name} ${gap}`);
  if (shellIntent || SHELL_FIRST_WORD_RE.test(payload)) {
    return { kind: "bash", command: firstLine };
  }
  if (/^to\s*=\s*python/i.test(gap) || /\bpython\b/i.test(name)) {
    if (/^[A-Za-z_][\w.]*\s*=[^=]/.test(payload)) return { kind: "py", code: payload };
  }
  return null;
}

/** Scan from an opening brace to its matching CLOSE (string/escape aware). */
export function balancedJsonFrom(s: string, openIdx: number): string | null {
  let depth = 0, inStr = false, esc = false;
  for (let i = openIdx; i < s.length; i++) {
    const ch = s[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (inStr) { if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) return s.slice(openIdx, i + 1); }
  }
  return null;
}

/** Recover Harmony/gpt-oss commentary tool-call syntax emitted as text. */
export function extractHarmonyTel(
  raw: string,
  validNames: Set<string>,
): Array<ParsedToolCall & { native: NativeToolCall }> {
  if (!raw || (raw.indexOf("to=") < 0 && raw.indexOf("tool=") < 0)) return [];
  const out: Array<ParsedToolCall & { native: NativeToolCall }> = [];
  const ANCHOR = /\b(?:assistant)?(?:to|tool)\s*=\s*(?:functions\.)?([A-Za-z_][\w.]*)/g;
  let m: RegExpExecArray | null;
  while ((m = ANCHOR.exec(raw)) !== null) {
    let name = m[1]
      .replace(/^functions\./i, "")
      .replace(/^tools?\./i, "")
      .replace(/(commentary|analysis)$/i, "");
    if (name.includes(".") && !validNames.has(name)) {
      const seg = name.split(".").pop() ?? "";
      const segAliased = aliasNativeName(seg);
      if (validNames.has(seg) || validNames.has(segAliased)) name = segAliased;
    }
    const from = raw.slice(m.index + m[0].length, m.index + m[0].length + 3000);
    const brace = from.indexOf("{");
    if (brace < 0) {
      const bare = bareTelPayload(from, name);
      if (bare) {
        if (bare.kind === "py") {
          out.push({
            name: "pyrun",
            args: { code: bare.code },
            native: { id: `tel_${m.index}_bare_py`, name: "pyrun", args: { code: bare.code } },
          });
        } else {
          out.push({
            name: "bash",
            args: { command: bare.command },
            native: { id: `tel_${m.index}_bare_bash`, name: "bash", args: { command: bare.command } },
          });
        }
      }
      ANCHOR.lastIndex = m.index + m[0].length;
      continue;
    }
    const json = balancedJsonFrom(from, brace);
    if (!json) { ANCHOR.lastIndex = m.index + m[0].length; continue; }
    ANCHOR.lastIndex = m.index + m[0].length + brace + json.length;
    let args: Record<string, unknown>;
    try { args = JSON.parse(json) as Record<string, unknown>; } catch { continue; }
    let toolName = name;
    let toolArgs = args;
    if (
      args && typeof args.name === "string" &&
      args.args && typeof args.args === "object" && !Array.isArray(args.args)
    ) {
      toolArgs = args.args as Record<string, unknown>;
      if (!validNames.has(toolName) && !validNames.has(aliasNativeName(toolName)))
        toolName = aliasNativeName(String(args.name));
    }
    if (
      (toolName === "write" || toolName === "edit") &&
      toolArgs.path === undefined &&
      typeof toolArgs.name === "string" &&
      /\.[A-Za-z0-9]{1,8}$/.test(toolArgs.name.trim())
    ) {
      toolArgs = { ...toolArgs, path: toolArgs.name.trim() };
    }
    if (Array.isArray(toolArgs.cmd)) {
      const parts = (toolArgs.cmd as unknown[]).map((x) => String(x));
      const command =
        /^(bash|sh)$/.test(parts[0] ?? "") && /^-lc?$/.test(parts[1] ?? "")
          ? parts.slice(2).join(" ")
          : parts.join(" ");
      if (command.trim()) {
        const heredocBody = pythonHeredocBody(command);
        if (heredocBody) {
          out.push({
            name: "pyrun",
            args: { code: heredocBody },
            native: { id: `tel_${m.index}_pyrun`, name: "pyrun", args: { code: heredocBody } },
          });
          continue;
        }
        toolName = "bash";
        toolArgs = { command };
      }
    }
    if (validNames.has(toolName)) {
      out.push({ name: toolName, args: toolArgs, native: { id: `tel_${m.index}_${toolName}`, name: toolName, args: toolArgs } });
      continue;
    }
    const aliased = aliasNativeName(toolName);
    if (validNames.has(aliased)) {
      out.push({ name: aliased, args: toolArgs, native: { id: `tel_${m.index}_${aliased}`, name: aliased, args: toolArgs } });
      continue;
    }
    if ((toolName === "assistant" || toolName === "assistantcode") && typeof toolArgs.path === "string") {
      const start = Number(toolArgs.line_start) || 1;
      const end = Number(toolArgs.line_end) || 0;
      const rargs: Record<string, unknown> = { path: toolArgs.path };
      if (end > start) { rargs.offset = start; rargs.limit = end - start + 1; }
      out.push({ name: "read", args: rargs, native: { id: `tel_${m.index}_read`, name: "read", args: rargs } });
    }
  }
  return out;
}

/** Recover Gemma tool calls (`<|tool_call>call:NAME{…}<tool_call|>` or `call:NAME{…}`). */
export function extractGemmaTel(
  raw: string,
  validNames: Set<string>,
): Array<ParsedToolCall & { native: NativeToolCall }> {
  const candidates = extractGemmaToolCalls(raw);
  if (!candidates.length) return [];
  const out: Array<ParsedToolCall & { native: NativeToolCall }> = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    let toolName = c.name;
    let toolArgs: Record<string, unknown> = { ...c.args };
    if (toolName.includes(".") && !validNames.has(toolName)) {
      const seg = toolName.split(".").pop() ?? "";
      const segAliased = aliasNativeName(seg);
      if (validNames.has(seg) || validNames.has(segAliased)) toolName = segAliased;
    }
    if (
      (toolName === "write" || toolName === "edit") &&
      toolArgs.path === undefined &&
      typeof toolArgs.name === "string" &&
      /\.[A-Za-z0-9]{1,8}$/.test(toolArgs.name.trim())
    ) {
      toolArgs = { ...toolArgs, path: toolArgs.name.trim() };
    }
    if (Array.isArray(toolArgs.cmd)) {
      const parts = (toolArgs.cmd as unknown[]).map((x) => String(x));
      const command =
        /^(bash|sh)$/.test(parts[0] ?? "") && /^-lc?$/.test(parts[1] ?? "")
          ? parts.slice(2).join(" ")
          : parts.join(" ");
      if (command.trim()) {
        const heredocBody = pythonHeredocBody(command);
        if (heredocBody) {
          out.push({
            name: "pyrun",
            args: { code: heredocBody },
            native: { id: `gtel_${i}_pyrun`, name: "pyrun", args: { code: heredocBody } },
          });
          continue;
        }
        toolName = "bash";
        toolArgs = { command };
      }
    }
    if (validNames.has(toolName)) {
      out.push({ name: toolName, args: toolArgs, native: { id: `gtel_${i}_${toolName}`, name: toolName, args: toolArgs } });
      continue;
    }
    const aliased = aliasNativeName(toolName);
    if (validNames.has(aliased)) {
      out.push({ name: aliased, args: toolArgs, native: { id: `gtel_${i}_${aliased}`, name: aliased, args: toolArgs } });
    }
  }
  return out;
}

const TEL_NARRATION_RE = new RegExp(
  "(?:assistant)?(?:analysis|commentary)?\\s*(?:to|tool)\\s*=\\s*[A-Za-z_][\\w.]*\\s*(?:code\\b)?[\\s\\S]*?(?=\\n?<mtool>|\\n?$)",
  "gi",
);

export function stripTelNarration(s: string): string {
  let out = s.replace(TEL_NARRATION_RE, "");
  out = out.replace(/<\/mtool>\s*(?:assistant\s*)+(?=<mtool>|$)/gi, "</mtool>\n");
  out = out.replace(/(?:^|\n)\s*(?:assistant\s*)+(?=<mtool>|$)/gi, "\n");
  out = out.replace(/\s*assist?(?:ant)?\s*$/i, "");
  return out;
}

/** Strip duplicate <mtool> blocks repeated more than 2× inside one reply. */
export function collapseRepeatedBlocks(text: string): string {
  const re = /<mtool>\s*([\s\S]*?)\s*<\/mtool>/g;
  const seen = new Map<string, number>();
  return text.replace(re, (whole, inner) => {
    const sig = inner.replace(/\s+/g, "");
    const n = seen.get(sig) ?? 0;
    seen.set(sig, n + 1);
    if (n < 2) return whole;
    return "";
  });
}

/** Collapse degenerate line-level repetition loops in a round's prose. */
export function collapseDegenerateRepetition(text: string): string {
  const lines = text.split(/\r?\n/);
  const counts = new Map<string, number>();
  for (const l of lines) {
    const key = l.trim();
    if (key.length < 25) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const looped = [...counts.entries()].filter(([, n]) => n >= 3);
  if (!looped.length) return text;
  const isLooped = new Set(looped.map(([k]) => k));
  const seen = new Set<string>();
  let dropped = 0;
  const out: string[] = [];
  for (const l of lines) {
    const key = l.trim();
    if (key.length >= 25 && isLooped.has(key)) {
      if (seen.has(key)) {
        dropped++;
        continue;
      }
      seen.add(key);
    }
    out.push(l);
  }
  return (
    out.join("\n").replace(/\n{3,}/g, "\n\n").trim() +
    `\n\n[system note: ${dropped} repeated lines collapsed — the generation entered a repetition loop; state the answer ONCE, do not re-derive it]`
  );
}
