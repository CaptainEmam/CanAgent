/* Text-protocol (<mtool>) tool-call parser family — moved VERBATIM from
 * agent.ts (ROADMAP 2.3): a pure module with zero imports so both the main
 * loop and the read-only subagent can share the exact same battle-tested
 * repair chain without an import cycle. agent.ts re-exports these symbols,
 * so every existing importer keeps working unchanged. */
"use strict";

export interface ParsedToolCall {
  name: string;
  args: Record<string, unknown>;
}

export const TOOL_BLOCK_RE = /<mtool>([\s\S]*?)<\/mtool>/g;

export function extractToolCalls(text: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  let lastClosedEnd = -1;
  for (const m of text.matchAll(TOOL_BLOCK_RE)) {
    parseToolJson(m[1].trim(), calls);
    lastClosedEnd = (m.index ?? 0) + m[0].length;
  }
  // Repair an UNCLOSED final <mtool> block (stream cut / max-tokens truncation):
  // if the JSON inside is complete, still execute it instead of failing the step.
  const open = text.indexOf("<mtool>", Math.max(0, lastClosedEnd));
  if (open !== -1 && open >= Math.max(0, lastClosedEnd)) {
    const inner = text.slice(open + 7).trim();
    if (inner) parseToolJson(inner, calls);
  }
  return calls;
}

/** Strict single-call parser for the LIVE stream scanner: repairs the common
 *  broken-JSON shapes (extra/missing brace at the end, stray top-level keys)
 *  immediately — only genuinely malformed blocks are left to the final pass. */
export function parseOneTool(body: string): ParsedToolCall | null {
  const t = body.trim();
  for (const candidate of [
    t, repairJson(t), balanceBraces(t), repairJson(balanceBraces(t)), balanceBraces(repairJson(t)),
    normalizeBadEscapes(t), repairJson(balanceBraces(normalizeBadEscapes(t))), balanceBraces(normalizeBadEscapes(t)),
  ]) {
    const call = finalizeCall(safeParse(candidate));
    if (call) return call;
  }
  // last resorts: complete-but-broken shapes with known reconstruction
  return salvageTrailingArgs(t) ?? rescueDoubleEscapedWrite(t) ?? rescueFullyEscaped(t);
}

/** LAST-resort rescue for the fully-escaped body disease: EVERY quote written
 *  as \" so no parser can ever see the structure (live session 29/10 12:59:
 *  read/walk calls died this way after all normal repairs — blank rounds and
 *  generic feedback followed). Only applied when every other repair FAILED,
 *  so valid calls are never touched; for read/walk/bash-style args (short
 *  strings) the blanket unescape reconstructs the intended call. A body that
 *  still fails to parse after this is genuinely unusable. */
function rescueFullyEscaped(body: string): ParsedToolCall | null {
  if (!body.includes('\\"')) return null;
  const call = finalizeCall(safeParse(body.replace(/\\"/g, '"')));
  return call;
}

/** Balance a broken JSON object's braces/brackets (string-aware). Real-world
 *  failure mode (seen repeatedly in live sessions): the model writes valid
 *  JSON everywhere EXCEPT one misplaced/extra closing brace at the end, or
 *  the trailing braces got cut. Balance surplus/missing closers so the
 *  object becomes parseable again instead of being thrown away. */
function balanceBraces(s: string): string {
  let inStr = false, esc = false, depth = 0;
  for (const ch of s) {
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
  }
  // surplus trailing closers → trim them from the end (never cut into strings)
  let end = s.length;
  while (depth < 0) {
    const t = s.slice(0, end).replace(/\s+$/, "");
    const last = t[t.length - 1];
    if (last === "}" || last === "]") { end = t.length - 1; depth++; }
    else break;
  }
  let out = s.slice(0, end);
  if (depth > 0) out += "}".repeat(depth);
  return out;
}

/** String-aware truncation check: returns true when a JSON tool-call body was
 *  genuinely cut off mid-stream (still inside a string literal OR with open
 *  structural braces/brackets remaining outside strings). Braces `{}` inside
 *  code strings (CSS, HTML, JS/TS, JSON, Python f-strings) are ignored so
 *  truncated large writes are always detected accurately. */
export function isTruncatedJson(s: string): boolean {
  let inStr = false;
  let esc = false;
  let depth = 0;
  let sawOpen = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (esc) { esc = false; continue; }
    if (inStr) {
      if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{" || ch === "[") { sawOpen = true; depth++; }
    else if (ch === "}" || ch === "]") { depth--; }
  }
  return inStr || (sawOpen && depth > 0);
}

/** Parse one tool-call JSON body, tolerating trailing commas / single quotes /
 *  misplaced extra braces. Fields the model wrote at the top level (instead of
 *  inside args) are merged into args — a very common gemma slip. */
function parseToolJson(body: string, out: ParsedToolCall[]): void {
  const norm = normalizeBadEscapes(body);
  const candidates = [
    body, repairJson(body), balanceBraces(body), repairJson(balanceBraces(body)), balanceBraces(repairJson(body)),
    norm, repairJson(balanceBraces(norm)), balanceBraces(norm),
  ];
  for (const candidate of candidates) {
    const call = finalizeCall(safeParse(candidate));
    if (call) { out.push(call); return; }
  }
  const salvaged = salvageTrailingArgs(body); // trailing top-level stragglers after a valid close
  const rescued = salvaged ?? rescueDoubleEscapedWrite(body) ?? rescueFullyEscaped(body); // complete-but-escaped writer blocks
  if (rescued) { out.push(rescued); return; }
  // tolerate truncated JSON whose args string got cut by the token limit —
  // ONLY when the body genuinely lacks a closing structure (string-aware so
  // `{}` inside CSS/JS/HTML/Python code never hides a real mid-string cutoff).
  const nameMatch = /"name"\s*:\s*"([a-z_-]+)"/.exec(body);
  const pathMatch = /"path"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(body);
  const looksCutOff = isTruncatedJson(body);
  if (nameMatch && looksCutOff) {
    const name = nameMatch[1];
    if (name === "write" || name === "edit") {
      out.push({
        name,
        args: {
          path: pathMatch ? jsonUnescape(pathMatch[1]) : "(file path cut off)",
          // content cut mid-string → refuse to guess; the agent will re-ask
          ...(name === "edit" ? { oldString: "", newString: "" } : {}),
          __truncated: true,
          __rawChars: body.length,
        },
      });
    }
  }
}

function safeParse(s: string): Record<string, unknown> | null {
  try { return JSON.parse(s) as Record<string, unknown>; } catch { return null; }
}

/** Validate a parsed object into a ParsedToolCall. Merges top-level stray keys
 *  (path/content/oldString/... the model wrote outside "args") into args. */
function finalizeCall(obj: Record<string, unknown> | null): ParsedToolCall | null {
  if (!obj || typeof obj.name !== "string" || !obj.name) return null;
  const name = obj.name.trim();
  const args: Record<string, unknown> =
    obj.args && typeof obj.args === "object" ? { ...(obj.args as Record<string, unknown>) } : {};
  for (const k of Object.keys(obj)) {
    if (k !== "name" && k !== "args" && args[k] === undefined) args[k] = obj[k];
  }
  return { name, args };
}

function repairJson(body: string): string {
  return body
    .replace(/,\s*([}\]])/g, "$1")
    .replace(/([{,]\s*)'([^']+)'\s*:/g, '$1"$2":')
    .replace(/:\s*'([^']*)'/g, (_s, v) => `: "${String(v).replace(/"/g, '\\"')}"`);
}

/** Decode the exact JSON string escapes inside a scraped raw value. */
function jsonUnescape(s: string): string {
  return s.replace(/\\u([0-9a-fA-F]{4})|\\(.)/g, (_s, hex: string, ch: string) => {
    if (hex) return String.fromCharCode(parseInt(hex, 16));
    if (ch === "n") return "\n";
    if (ch === "t") return "\t";
    if (ch === "r") return "\r";
    return ch;
  });
}

/** Fix the "invalid escape" mangler (real case: 2 lost giant rounds in session
 *  23-25: "Bad escaped character in JSON at position 2335" — the model wrote a
 *  stray backslash before a SPACE mid-code inside an otherwise valid 7300-char
 *  edit block). Scanner: inside strings, a backslash whose follower is not a
 *  legal JSON escape char (space, bare letters, digits…) has its backslash
 *  dropped while the raw char is kept; a real newline/tab follower becomes the
 *  proper escape; legal escapes (\n \" \\ \uXXXX) pass through untouched.
 *
 *  DEEP AUDIT P1-8 — the mangled-directory bug: the blanket drop turned a
 *  model-written Windows path ("Users\Dev\Desktop\Can_project\app\main.py")
 *  into a FLAT name, and mkdir built a garbage directory tree in the
 *  workspace (the `UsersDevDesktopCan_project` artifact). Strings that look
 *  like Windows paths (drive-letter pattern, or >=3 backslash+letter
 *  separators) now DOUBLE their stray backslashes instead — the path value
 *  survives verbatim — while 1-2 stray typos keep the proven drop behavior. */
const LEGAL_JSON_ESCAPE = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);

function stringLooksLikeWindowsPath(body: string): boolean {
  if (/[a-z]:\\/i.test(body)) return true;
  let invalid = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "\\") continue;
    if (!LEGAL_JSON_ESCAPE.has(body[i + 1])) invalid++;
  }
  return invalid >= 3;
}

export function normalizeBadEscapes(s: string): string {
  const out: string[] = [];
  let inStr = false, esc = false;
  let escapeMode = false; // per-string: preserve stray backslashes (paths)
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (esc) {
      esc = false;
      if (LEGAL_JSON_ESCAPE.has(ch)) {
        out.push("\\", ch); // legal escape — keep both chars
      } else if (ch === "u") {
        const hex = s.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { out.push("\\u", hex); i += 4; }
        else if (escapeMode) out.push("u"); // path string → keep backslash, keep u (no bad \u escape)
        else out.push("u"); // \u without 4 hex digits → drop the backslash
      } else if (ch === "\n") out.push("\\n"); // raw newline after backslash
      else if (ch === "\r") out.push("\\r");
      else if (ch === "\t") out.push("\\t");
      else if (escapeMode) out.push("\\\\", ch); // path string → DOUBLE the backslash, keep the char
      else out.push(ch); // stray escape (\ space) → drop backslash, keep raw char
      continue;
    }
    if (inStr) {
      if (ch === "\\") { esc = true; continue; }
      out.push(ch);
      if (ch === '"') inStr = false;
      continue;
    }
    out.push(ch);
    if (ch === '"') {
      inStr = true; // a quote outside a string OPENS one — decide its mode now
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === "\\") { j += 2; continue; }
        if (s[j] === '"') break;
        j++;
      }
      escapeMode = stringLooksLikeWindowsPath(s.slice(i + 1, j));
    }
  }
  return out.join("");
}

/** Salvage the "top-level straggler after a complete JSON" shape (real case: 3
 *  lost rounds in session 23-25 — 700-char edit blocks whose body was VALID up
 *  to the root's closing brace, then `,"path":"x"}}` was written OUTSIDE the
 *  object: "Unexpected non-whitespace character after JSON at position N").
 *  V8 hands us N for free: parse the valid prefix, scrape the recognizable
 *  key/value pairs from the trailing garbage, and merge them into args. */
export function salvageTrailingArgs(body: string): ParsedToolCall | null {
  let pos = -1;
  try { JSON.parse(body); return null; } // fully valid — not this disease
  catch (e) {
    const m = /Unexpected non-whitespace character after JSON at position (\d+)/.exec(
      e instanceof Error ? e.message : String(e));
    if (!m) return null;
    pos = Number(m[1]);
  }
  if (pos < 1) return null;
  let cut = body.slice(0, pos);
  const tailComma = /,\s*$/.exec(cut);
  if (tailComma) cut = cut.slice(0, tailComma.index);
  const call = finalizeCall(safeParse(cut));
  if (!call) return null;
  const rest = body.slice(pos);
  if (rest.length > 8000) return call; // garbage too big to trust — prefix only
  const pairRe = /"(path|oldString|newString|content|command)"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  for (const m2 of rest.matchAll(pairRe)) {
    const k = m2[1];
    if (call.args[k] === undefined) call.args[k] = jsonUnescape(m2[2]);
  }
  return call;
}

/** Rescue the "double-escaped writer" disease (real case: 3 lost rounds in a
 *  live session). The model escapes the quotes that must CLOSE JSON values
 *  (writes \",\"path\":\"x\"}} instead of ", "path":"x"}}), so the content
 *  string never closes and JSON.parse dies on "Bad control character in
 *  string literal" at the padding newline. Reconstruction: identify the tail
 *  path marker and the content span, JSON-decode the content to its real
 *  text, and rebuild the call. Only giant `write` blocks suffer this (edit
 *  fails safely with normal feedback). */
export function rescueDoubleEscapedWrite(body: string): ParsedToolCall | null {
  const t = body.trim().replace(/\r+/g, "");
  if (!/"name"\s*:\s*"write"/.test(t) || /"content"\s*:/.test(t) === false) return null;
  // tolerant tail:  ...\n\?",\?\"path\?":\?"VALUE\?"}}  — the quote that CLOSES
  // the content string was escaped (never closed), then the path key follows.
  const tail = /\\*"\s*,\s*\\*"\s*path\s*\\*"\s*:\s*\\*"\s*([^"\\]+?)\s*\\*"\s*\}\s*\}\s*$/.exec(t);
  if (!tail) return null;
  const path = tail[1].trim();
  const vm = /"content"\s*:\s*"([\s\S]*)$/.exec(t);
  if (!vm) return null;
  // value span = after the opening quote, up to the tail start (which begins
  // at the escaped closer), minus any dangling quote debris at the very end
  const valueStart = vm.index + vm[0].length - vm[1].length;
  const raw = t.slice(valueStart, tail.index).replace(/\\?"\s*$/, "");
  // JSON-unpack: \n → newline, \" → quote, \\ → backslash (exact JSON escapes)
  const content = raw.replace(/\\(.)/g, (_s, ch: string) =>
    ch === "n" ? "\n" : ch === "t" ? "\t" : ch === "r" ? "\r" : ch === '"' ? '"' : ch === "\\" ? "\\" : "\\" + ch,
  );
  return { name: "write", args: { path, content } };
}

/* ── QWEN & GLM DRIFT RECOVERY (deep RCA session1 + GLM-4.7 audit) ──────
 *  Under KV-cache stress / long contexts models drift from <mtool> back to
 *  their PRE-TRAINED tool-call syntaxes:
 *    <tool_call>{"name":"x","arguments":{…}}</tool_call>              (Qwen3 / Hermès)
 *    <tool_call>name<arg_key>k</arg_key><arg_value>v</arg_value></tool_call> (GLM-4.5 / 4.7)
 *    <function=name>{…}</function>                                    (Qwen2.5 legacy)
 *  Every drift round used to hit MALFORMED_MARKERS (`<tool_call` is a banned
 *  foreign tag) and burn the malformed budget → 4-strike protocol collapse.
 *  These recover the trained shapes into REAL calls; agent.ts synthesizes
 *  them into the stored turn as proper <mtool> blocks (protocol coherence)
 *  and strips the drift spans from the kept text so history never re-teaches
 *  the drifted shape. The degenerate garbage shape (`<tool_call> {"tool>`,
 *  no parsable body) yields NO call — the MalformedGuard feedback remains
 *  the right teacher for that one. ── */
const GLM_BOOL_ARG_KEYS = new Set(["append", "replaceAll", "fullPage", "submit"]);
const GLM_INT_ARG_KEYS = new Set(["depth", "offset", "limit", "timeout", "amount", "ref"]);

function parseGlmXmlToolBody(body: string, validNames?: Set<string>): ParsedToolCall | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  // Bare zero-arg GLM call: <tool_call>browser_snapshot</tool_call>
  if (/^[a-zA-Z_][\w.-]*$/.test(trimmed)) {
    if (validNames && validNames.has(trimmed)) return { name: trimmed, args: {} };
    return null;
  }
  if (!trimmed.includes("<arg_key>")) return null;
  const head = /^([a-zA-Z_][\w.-]*)\s*(?=<arg_key>)/.exec(trimmed);
  if (!head) return null;
  const name = head[1].trim();
  if (validNames && !validNames.has(name)) return null;
  const args: Record<string, unknown> = {};
  const pairRe = /<arg_key>\s*([\s\S]*?)\s*<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
  let matched = 0;
  for (const m of trimmed.matchAll(pairRe)) {
    const k = m[1].trim();
    if (!k) continue;
    matched++;
    const rawVal = m[2];
    const trimVal = rawVal.trim();
    if (GLM_BOOL_ARG_KEYS.has(k) && (trimVal === "true" || trimVal === "false")) {
      args[k] = trimVal === "true";
    } else if (GLM_INT_ARG_KEYS.has(k) && /^-?\d+$/.test(trimVal)) {
      args[k] = Number(trimVal);
    } else {
      // Preserve exact string contents (especially file content / oldString / newString)
      // — only trim surrounding whitespace on short non-code metadata fields like path/url.
      args[k] = k === "content" || k === "oldString" || k === "newString" ? rawVal : trimVal;
    }
  }
  if (matched === 0) return null;
  return { name, args };
}

export function extractQwenDrift(
  text: string,
  validNames?: Set<string>,
): { calls: ParsedToolCall[]; spans: string[] } {
  const calls: ParsedToolCall[] = [];
  const spans: string[] = [];
  if (!text || (!text.includes("<tool_call") && !text.includes("<function="))) return { calls, spans };
  let remaining = text;
  for (const m of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    const inner = m[1];
    const fnMatch = /<function=([a-zA-Z_][\w.-]*)>\s*([\s\S]*?)\s*<\/function>/.exec(inner);
    const call = fnMatch
      ? finalizeQwenBody(fnMatch[2], fnMatch[1])
      : (parseGlmXmlToolBody(inner, validNames) ?? finalizeQwenBody(inner));
    if (call && (!validNames || validNames.has(call.name))) {
      calls.push(call);
      spans.push(m[0]);
      remaining = remaining.replace(m[0], "");
    }
  }
  for (const m of remaining.matchAll(/<function=([a-zA-Z_][\w.-]*)>\s*([\s\S]*?)\s*<\/function>/g)) {
    const call = finalizeQwenBody(m[2], m[1]);
    if (call && (!validNames || validNames.has(call.name))) { calls.push(call); spans.push(m[0]); }
  }
  return { calls, spans };
}

/** Parse Qwen3/3.6 XML parameter blocks: `<parameter=key>value</parameter>`. */
function parseQwenXmlParams(body: string): Record<string, unknown> | null {
  if (!body.includes("<parameter=")) return null;
  const args: Record<string, unknown> = {};
  let matched = 0;
  for (const pm of body.matchAll(/<parameter=([a-zA-Z_][\w.-]*)>([\s\S]*?)<\/parameter>/g)) {
    const key = pm[1].trim();
    const raw = pm[2].replace(/^\r?\n/, "").replace(/\r?\n$/, "");
    const trimmed = raw.trim();
    let val: unknown = raw.includes("\n") ? raw : trimmed;
    if (/^(?:true|false)$/i.test(trimmed)) val = trimmed.toLowerCase() === "true";
    else if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) val = Number(trimmed);
    else if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try { val = JSON.parse(trimmed); } catch { /* keep string */ }
    }
    args[key] = val;
    matched++;
  }
  return matched > 0 ? args : null;
}

/** Parse one Qwen-syntax body through the standard repair chain, then
 *  normalize Qwen's `arguments` wrapper key into the flat args shape.
 *  `<function=name>` bodies are BARE args objects (no "name" key) — the tag
 *  itself names the call, so the nameless body is parsed directly. */
function finalizeQwenBody(body: string, forcedName?: string): ParsedToolCall | null {
  if (forcedName) {
    const xmlArgs = parseQwenXmlParams(body);
    if (xmlArgs) return { name: forcedName.trim(), args: xmlArgs };
  }
  const parsed = parseOneTool(body);
  const resName = (forcedName || parsed?.name || "").trim();
  if (!resName) return null;
  if (parsed) {
    const inner = parsed.args["arguments"];
    const args = inner && typeof inner === "object" && !Array.isArray(inner)
      ? { ...(inner as Record<string, unknown>) }
      : parsed.args;
    return { name: resName, args };
  }
  // tag-named call whose body is a bare args JSON the repair chain rejected
  // (no "name" key inside) — parse it directly and use the rest as args
  const direct = safeParse(normalizeBadEscapes(body));
  if (direct && typeof direct === "object") {
    const { name: _n, args: _a, ...rest } = direct as Record<string, unknown>;
    const innerArgs = rest["arguments"] && typeof rest["arguments"] === "object"
      ? rest["arguments"] as Record<string, unknown>
      : rest;
    return { name: resName, args: { ...innerArgs } };
  }
  return null;
}

/** Deterministic key-sorted JSON serialization so tool calls with identical
 *  arguments in different key order (e.g. `{"ref":"1","text":"a"}` vs
 *  `{"text":"a","ref":"1"}`) always hash to the exact same signature. */
function stableStringify(val: unknown, seen = new WeakSet<object>()): string {
  if (val === null || val === undefined || typeof val !== "object") {
    return JSON.stringify(val);
  }
  if (seen.has(val)) return '"[Circular]"';
  seen.add(val);
  if (Array.isArray(val)) {
    const out = "[" + val.map((item) => stableStringify(item, seen)).join(",") + "]";
    seen.delete(val);
    return out;
  }
  const rec = val as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    if (rec[k] === undefined) continue;
    pairs.push(`${JSON.stringify(k)}:${stableStringify(rec[k], seen)}`);
  }
  seen.delete(val);
  return "{" + pairs.join(",") + "}";
}

/** Repeat-detection signature for a tool call — moved VERBATIM from agent.ts
 *  (Phase 1b): for edit/write it is targeted — a repeated `edit` with the
 *  SAME path+oldString is the observed failure mode (29× in one real message),
 *  even when `newString` jitters between tries. */
export function callSignature(call: ParsedToolCall): string {
  const a = call.args ?? {};
  switch (call.name) {
    case "edit":
      return `edit\u0000${String(a.path ?? "")}\u0000${String(a.oldString ?? "")}`;
    case "write":
      return `write\u0000${String(a.path ?? "")}\u0000${a.append === true ? "append\u0000" : ""}${String(a.content ?? "")}`;
    case "bash":
      return `bash\u0000${String(a.command ?? "")}`;
    default:
      return `${call.name}\u0000${stableStringify(a)}`;
  }
}
