/**
 * Streaming partial-JSON diff extractor for live `write` / `edit` / `edits[]`
 * tool_calls deltas. Pure, zero-I/O, never throws on incomplete JSON fragments.
 *
 * Powers the collapsed-by-default live `+N -M` badge beside filenames in the UI
 * (plus opt-in live diff rows if the user clicks a streaming card open).
 */

export interface ToolStreamPreviewRow {
  k: "add" | "del" | "sep";
  t: string;
}

export interface ToolStreamPreview {
  key: string;
  name: "write" | "edit";
  path: string;
  append?: boolean;
  added: number;
  removed: number;
  bytes: number;
  previewRows: ToolStreamPreviewRow[];
}

export interface ToolCallStreamDelta {
  index: number;
  id: string;
  name: string;
  argsStr: string;
}

const PREVIEW_MAX_ROWS = 80;
const PREVIEW_MAX_LINE_CHARS = 240;

function countLinesFast(s: string): number {
  if (!s) return 0;
  const trimmed = s.endsWith("\n") ? s.slice(0, -1) : s;
  if (!trimmed) return 1;
  let n = 1;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) === 10) n++;
  }
  return n;
}

/** Decode a JSON string literal starting at the opening `"` index (even if incomplete/unclosed). */
function readJsonStringAt(raw: string, openQuoteIdx: number): { value: string; endIdx: number; complete: boolean } {
  let out = "";
  let i = openQuoteIdx + 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '"') {
      return { value: out, endIdx: i + 1, complete: true };
    }
    if (ch === "\\") {
      if (i + 1 >= raw.length) {
        // Incomplete escape at end of streaming chunk — wait for next token
        return { value: out, endIdx: raw.length, complete: false };
      }
      const next = raw[i + 1];
      if (next === "n") { out += "\n"; i += 2; continue; }
      if (next === "r") { out += "\r"; i += 2; continue; }
      if (next === "t") { out += "\t"; i += 2; continue; }
      if (next === '"') { out += '"'; i += 2; continue; }
      if (next === "\\") { out += "\\"; i += 2; continue; }
      if (next === "/") { out += "/"; i += 2; continue; }
      if (next === "b") { out += "\b"; i += 2; continue; }
      if (next === "f") { out += "\f"; i += 2; continue; }
      if (next === "u") {
        if (i + 6 > raw.length) {
          return { value: out, endIdx: raw.length, complete: false };
        }
        const hex = raw.slice(i + 2, i + 6);
        const code = parseInt(hex, 16);
        if (!Number.isNaN(code)) out += String.fromCharCode(code);
        i += 6;
        continue;
      }
      out += next;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return { value: out, endIdx: raw.length, complete: false };
}

/** Scan top-level (depth=1) keys of a partial JSON object for string/boolean fields. */
function scanTopLevelFields(raw: string): {
  strings: Map<string, { value: string; complete: boolean }>;
  booleans: Map<string, boolean>;
  editsStart: number;
} {
  const strings = new Map<string, { value: string; complete: boolean }>();
  const booleans = new Map<string, boolean>();
  let editsStart = -1;

  let i = raw.indexOf("{");
  if (i < 0) return { strings, booleans, editsStart };
  i++;
  let depth = 1;

  while (i < raw.length && depth >= 1) {
    // Skip whitespace & commas
    while (i < raw.length && /[\s,]/.test(raw[i])) i++;
    if (i >= raw.length) break;
    const ch = raw[i];
    if (ch === "}") { depth--; i++; continue; }
    if (depth === 1 && ch === '"') {
      const key = readJsonStringAt(raw, i);
      if (!key.complete) break;
      i = key.endIdx;
      while (i < raw.length && /\s/.test(raw[i])) i++;
      if (raw[i] !== ":") continue;
      i++;
      while (i < raw.length && /\s/.test(raw[i])) i++;
      if (i >= raw.length) break;

      const vch = raw[i];
      if (vch === '"') {
        const val = readJsonStringAt(raw, i);
        strings.set(key.value, { value: val.value, complete: val.complete });
        i = val.endIdx;
        if (!val.complete) break;
        continue;
      }
      if (vch === "[") {
        if (key.value === "edits") editsStart = i;
        // Skip nested array while tracking quotes/brackets
        let arrDepth = 1;
        i++;
        while (i < raw.length && arrDepth > 0) {
          if (raw[i] === '"') {
            const s = readJsonStringAt(raw, i);
            i = s.endIdx;
            if (!s.complete) return { strings, booleans, editsStart };
            continue;
          }
          if (raw[i] === "[" || raw[i] === "{") arrDepth++;
          else if (raw[i] === "]" || raw[i] === "}") arrDepth--;
          i++;
        }
        continue;
      }
      if (vch === "{") {
        let objDepth = 1;
        i++;
        while (i < raw.length && objDepth > 0) {
          if (raw[i] === '"') {
            const s = readJsonStringAt(raw, i);
            i = s.endIdx;
            if (!s.complete) return { strings, booleans, editsStart };
            continue;
          }
          if (raw[i] === "{" || raw[i] === "[") objDepth++;
          else if (raw[i] === "}" || raw[i] === "]") objDepth--;
          i++;
        }
        continue;
      }
      // Primitive (true/false/null/number)
      const start = i;
      while (i < raw.length && !/[\s,}\]]/.test(raw[i])) i++;
      const lit = raw.slice(start, i);
      if (lit === "true") booleans.set(key.value, true);
      else if (lit === "false") booleans.set(key.value, false);
      continue;
    }
    i++;
  }
  return { strings, booleans, editsStart };
}

/** Extract completed or currently-streaming `{ oldString, newString }` items from `"edits":[ ... ]`. */
function scanPartialEditsArray(raw: string, editsStart: number): Array<{ oldString: string; newString: string }> {
  const out: Array<{ oldString: string; newString: string }> = [];
  let i = editsStart + 1;
  while (i < raw.length) {
    while (i < raw.length && /[\s,]/.test(raw[i])) i++;
    if (i >= raw.length || raw[i] === "]") break;
    if (raw[i] !== "{") { i++; continue; }
    i++;
    let oldString = "";
    let newString = "";
    let sawField = false;
    while (i < raw.length) {
      while (i < raw.length && /[\s,]/.test(raw[i])) i++;
      if (i >= raw.length) break;
      if (raw[i] === "}") { i++; break; }
      if (raw[i] !== '"') { i++; continue; }
      const k = readJsonStringAt(raw, i);
      if (!k.complete) { i = raw.length; break; }
      i = k.endIdx;
      while (i < raw.length && /\s/.test(raw[i])) i++;
      if (raw[i] !== ":") continue;
      i++;
      while (i < raw.length && /\s/.test(raw[i])) i++;
      if (i >= raw.length) break;
      if (raw[i] === '"') {
        const v = readJsonStringAt(raw, i);
        i = v.endIdx;
        if (k.value === "oldString") { oldString = v.value; sawField = true; }
        else if (k.value === "newString") { newString = v.value; sawField = true; }
        if (!v.complete) { i = raw.length; break; }
      } else {
        while (i < raw.length && !/[\s,}]/.test(raw[i])) i++;
      }
    }
    if (sawField) out.push({ oldString, newString });
  }
  return out;
}

function appendPreviewRows(
  rows: ToolStreamPreviewRow[],
  kind: "add" | "del",
  text: string,
): void {
  if (!text) return;
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.endsWith("\n") ? normalized.slice(0, -1).split("\n") : normalized.split("\n");
  for (const line of lines) {
    rows.push({
      k: kind,
      t: line.length > PREVIEW_MAX_LINE_CHARS ? line.slice(0, PREVIEW_MAX_LINE_CHARS - 1) + "…" : line,
    });
  }
}

/** Extract a lightweight live diff preview from a streaming `write` or `edit` tool call. */
export function extractToolStreamPreview(
  key: string,
  name: string,
  argsStr: string,
): ToolStreamPreview | null {
  if (name !== "write" && name !== "edit") return null;
  if (!argsStr || argsStr.length < 4) return null;

  const { strings, booleans, editsStart } = scanTopLevelFields(argsStr);
  const pathField = strings.get("path");
  if (!pathField || !pathField.complete) return null;
  const filePath = pathField.value.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!filePath) return null;

  const rows: ToolStreamPreviewRow[] = [];

  if (name === "write") {
    const content = strings.get("content")?.value ?? "";
    const append = booleans.get("append") === true;
    const added = countLinesFast(content);
    appendPreviewRows(rows, "add", content);
    return {
      key,
      name: "write",
      path: filePath,
      append,
      added,
      removed: 0,
      bytes: content.length,
      previewRows: rows.length > PREVIEW_MAX_ROWS ? rows.slice(-PREVIEW_MAX_ROWS) : rows,
    };
  }

  // `edit`: either atomic `edits: [...]` or single `oldString`/`newString`
  if (editsStart >= 0) {
    const items = scanPartialEditsArray(argsStr, editsStart);
    let added = 0;
    let removed = 0;
    let bytes = 0;
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      if (items.length > 1) rows.push({ k: "sep", t: `@@ Edit ${idx + 1}/${items.length} @@` });
      removed += countLinesFast(it.oldString);
      added += countLinesFast(it.newString);
      bytes += it.oldString.length + it.newString.length;
      appendPreviewRows(rows, "del", it.oldString);
      appendPreviewRows(rows, "add", it.newString);
    }
    return {
      key,
      name: "edit",
      path: filePath,
      added,
      removed,
      bytes,
      previewRows: rows.length > PREVIEW_MAX_ROWS ? rows.slice(-PREVIEW_MAX_ROWS) : rows,
    };
  }

  const oldStr = strings.get("oldString")?.value ?? "";
  const newStr = strings.get("newString")?.value ?? "";
  const removed = countLinesFast(oldStr);
  const added = countLinesFast(newStr);
  appendPreviewRows(rows, "del", oldStr);
  appendPreviewRows(rows, "add", newStr);

  return {
    key,
    name: "edit",
    path: filePath,
    added,
    removed,
    bytes: oldStr.length + newStr.length,
    previewRows: rows.length > PREVIEW_MAX_ROWS ? rows.slice(-PREVIEW_MAX_ROWS) : rows,
  };
}

/** Per-round throttled tracker for streaming `write`/`edit` tool_calls deltas. */
export function createToolStreamTracker(
  roundPrefix: string,
  emit: (preview: ToolStreamPreview) => void,
  throttleMs = 70,
): {
  onDelta: (slot: ToolCallStreamDelta) => void;
  flush: () => void;
} {
  const lastEmitAt = new Map<string, number>();
  const lastSig = new Map<string, string>();
  const pending = new Map<string, ToolCallStreamDelta>();

  const tryEmit = (slot: ToolCallStreamDelta, force: boolean) => {
    if (slot.name !== "write" && slot.name !== "edit") return;
    const key = `${roundPrefix}:${slot.index}`;
    const now = Date.now();
    const prevAt = lastEmitAt.get(key) ?? 0;
    if (!force && now - prevAt < throttleMs) {
      pending.set(key, slot);
      return;
    }
    pending.delete(key);
    const preview = extractToolStreamPreview(key, slot.name, slot.argsStr);
    if (!preview) return;
    const sig = `${preview.path}|${preview.added}|${preview.removed}|${preview.bytes}|${preview.append ? 1 : 0}`;
    if (lastSig.get(key) === sig) return;
    lastSig.set(key, sig);
    lastEmitAt.set(key, now);
    emit(preview);
  };

  return {
    onDelta(slot: ToolCallStreamDelta) {
      tryEmit(slot, false);
    },
    flush() {
      for (const slot of pending.values()) {
        tryEmit(slot, true);
      }
      pending.clear();
    },
  };
}
