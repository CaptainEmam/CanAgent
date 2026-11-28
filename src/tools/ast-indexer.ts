/* ── AST INDEXER (ADR-003 gap #2 — المرحلة الثانية: Tree-Sitter, read-only) ─
 * فهرس دلالي للملفات: دوال/كلاسات بالأسماء والنطاقات والتواقيع — Table of
 * Contents للموديل بدل قراءة ملف 5000 سطر كاملاً.
 *
 * المحرك: web-tree-sitter (WASM — صفر تجميع native، متوافق مع قانون النشر
 * من dist/ بلا node_modules). يُحمَّل lazily وذاكرته module-level؛ أي فشل
 * تحميل أو امتداد غير مدعوم → regex fallback (قائمة رموز أقل دقة لكنها
 * مفيدة). read-only بالكامل: لا يكتب ولا يعدل — أدوات edit/write لم تُمس.
 *
 * TS/TSX: يُفهرس بقاعدة javascript (تغطي معظم التعريفات؛ صيغ TS الخاصة قد
 * تعطي ERROR nodes جزئية — الرموز الصحيحة تبقى صحيحة). ── */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export interface AstSymbol {
  name: string;
  kind: "function" | "class" | "method";
  /** 1-based inclusive */
  startLine: number;
  endLine: number;
  signature: string;
}

export interface AstIndex {
  symbols: AstSymbol[];
  /** "ast" = tree-sitter (WASM) | "regex" = fallback بلا wasm */
  engine: "ast" | "regex";
}

/* ── lazy wasm loader ─────────────────────────────────────────────────── */
type WasmTree = { rootNode: WasmNode; delete?: () => void };
type WasmParser = { parse: (src: string) => WasmTree };
type WasmNode = {
  type: string;
  startIndex: number;
  endIndex: number;
  hasError: boolean;
  childForFieldName: (field: string) => WasmNode | null;
  children: WasmNode[];
};

let wasmReady: Promise<Record<string, WasmParser> | null> | null = null;
const PY_WASM = "node_modules/tree-sitter-python/tree-sitter-python.wasm";
const JS_WASM = "node_modules/tree-sitter-javascript/tree-sitter-javascript.wasm";

/** تحميل كسول آمن: أي فشل → null (المسار الـ regex يتكفل). */
async function wasmParsers(): Promise<Record<string, WasmParser> | null> {
  if (wasmReady) return wasmReady;
  wasmReady = (async () => {
      try {
        // web-tree-sitter ships CJS types only (.d.cts) — a typed import() is
        // unresolvable for tsc; resolve through createRequire (indirect eval
        // has no `require` in scope — live RCA of the regex-fallback crash).
        const nodeRequire = require("node:module").createRequire(__filename);
        const wt = nodeRequire("web-tree-sitter") as unknown as {
          Parser: { init: () => Promise<void>; new (): WasmParser & { setLanguage: (l: unknown) => void } };
          Language: { load: (p: string) => Promise<unknown> };
        };
        const { Parser, Language } = wt;
        await Parser.init();
      const mk = async (wasm: string) => {
        const lang = await Language.load(wasm);
        const p = new Parser() as WasmParser & { setLanguage: (l: unknown) => void };
        p.setLanguage(lang);
        return p as WasmParser;
      };
      const out: Record<string, WasmParser> = {};
      if (fs.existsSync(PY_WASM)) out.py = await mk(PY_WASM);
      if (fs.existsSync(JS_WASM)) out.js = await mk(JS_WASM);
      return Object.keys(out).length ? out : null;
    } catch {
      return null;
    }
  })();
  return wasmReady;
}

/* ── signature extraction ─────────────────────────────────────────────── */
function signatureOf(src: string, node: WasmNode, bodyField: WasmNode | null): string {
  const end = bodyField ? bodyField.startIndex : Math.min(node.endIndex, node.startIndex + 200);
  let sig = src.slice(node.startIndex, end).replace(/\s+/g, " ").trim();
  if (!sig) sig = src.slice(node.startIndex, node.startIndex + 120).replace(/\s+/g, " ").trim();
  if (sig.length > 160) sig = sig.slice(0, 157) + "…";
  return sig;
}

const PY_SKIP = new Set(["decorated_definition", "block", "module"]);

/* ── python AST walk ──────────────────────────────────────────────────── */
function walkPython(src: string, node: WasmNode, out: AstSymbol[], cls: string | null, lineOf: (i: number) => number): void {
  if (node.type === "function_definition") {
    const nameNode = node.childForFieldName("name");
    const body = node.childForFieldName("body");
    const name = nameNode ? nameNode.startIndex !== undefined ? src.slice(nameNode.startIndex, nameNode.endIndex) : "" : "";
    if (name) {
      out.push({
        name: cls ? `${cls}.${name}` : name,
        kind: cls ? "method" : "function",
        startLine: lineOf(node.startIndex),
        endLine: lineOf(Math.max(node.endIndex - 1, node.startIndex)),
        signature: signatureOf(src, node, body),
      });
    }
    const inner = cls ? `${cls}.${name}` : null;
    for (const c of node.children) walkPython(src, c, out, inner, lineOf);
    return;
  }
  if (node.type === "class_definition") {
    const nameNode = node.childForFieldName("name");
    const body = node.childForFieldName("body");
    const name = nameNode ? src.slice(nameNode.startIndex, nameNode.endIndex) : "";
    if (name) {
      out.push({
        name,
        kind: "class",
        startLine: lineOf(node.startIndex),
        endLine: lineOf(Math.max(node.endIndex - 1, node.startIndex)),
        signature: signatureOf(src, node, body),
      });
      for (const c of node.children) walkPython(src, c, out, name, lineOf);
      return;
    }
  }
  // كل الأنواع الأخرى (module/block/decorated_definition/...) حاويات —
  // النزول إلزامي: skip هنا كان يعزل الفهرس عن الشجرة كلها (audit bug).
  for (const c of node.children) walkPython(src, c, out, cls, lineOf);
}

/* ── javascript/typescript AST walk ───────────────────────────────────── */
const JS_FUNC = new Set(["function_declaration", "generator_function_declaration", "function_signature"]);
const JS_CLASS = new Set(["class_declaration", "class"]);
const JS_METHOD = new Set(["method_definition", "method_signature"]);

function walkJs(src: string, node: WasmNode, out: AstSymbol[], cls: string | null, lineOf: (i: number) => number): void {
  let kind: AstSymbol["kind"] | null = null;
  if (JS_FUNC.has(node.type)) kind = cls ? "method" : "function";
  else if (JS_CLASS.has(node.type)) kind = "class";
  else if (JS_METHOD.has(node.type)) kind = "method";
  if (kind) {
    const nameNode = node.childForFieldName("name");
    const body = node.childForFieldName("body");
    const name = nameNode ? src.slice(nameNode.startIndex, nameNode.endIndex) : "";
    if (name) {
      out.push({
        name: kind === "method" && cls ? `${cls}.${name}` : name,
        kind,
        startLine: lineOf(node.startIndex),
        endLine: lineOf(Math.max(node.endIndex - 1, node.startIndex)),
        signature: signatureOf(src, node, body),
      });
      if (kind === "class") {
        for (const c of node.children) walkJs(src, c, out, name, lineOf);
        return;
      }
      return;
    }
  }
  for (const c of node.children) walkJs(src, c, out, cls, lineOf);
}

/* ── regex fallback (صفر deps: نشر dist بدون node_modules) ────────────── */
export function indexWithRegex(src: string, lang: "py" | "js"): AstSymbol[] {
  const lines = src.split("\n");
  const out: AstSymbol[] = [];
  const DEF_RE =
    lang === "py"
      ? /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)/
      : /^(\s*)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/;
  const CLASS_RE =
    lang === "py"
      ? /^(\s*)class\s+([A-Za-z_]\w*)/
      : /^(\s*)(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
  const marks: Array<{ line: number; indent: number; name: string; kind: "function" | "class" | "method" }> = [];
  let currentClass: string | null = null;
  let classIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const cls = CLASS_RE.exec(lines[i]);
    if (cls) {
      currentClass = cls[2];
      classIndent = cls[1].length;
      marks.push({ line: i, indent: cls[1].length, name: currentClass, kind: "class" });
      continue;
    }
    const dfn = DEF_RE.exec(lines[i]);
    if (dfn) {
      const indent = dfn[1].length;
      // a python class body that ended (dedent below the class header)
      if (currentClass && lang === "py" && indent <= classIndent) currentClass = null;
      marks.push({
        line: i,
        indent,
        name: currentClass && lang === "py" ? `${currentClass}.${dfn[2]}` : dfn[2],
        kind: indent > 0 ? "method" : "function",
      });
    }
  }
  // line → smallest indent of a mark starting there (O(1) lookup): the old
  // marks.some() per scanned line cost O(lines × symbols) in this loop.
  const markIndentAt = new Map<number, number>();
  for (const mk of marks) {
    const prev = markIndentAt.get(mk.line);
    if (prev === undefined || mk.indent < prev) markIndentAt.set(mk.line, mk.indent);
  }
  for (let k = 0; k < marks.length; k++) {
    const start = marks[k].line;
    let end = start;
    for (let j = start + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      const otherIndent = markIndentAt.get(j);
      if (t && otherIndent !== undefined && otherIndent <= marks[k].indent) break;
      if (lang === "py" && t && lines[j].search(/\S/) <= marks[k].indent && !/^\s*[)\]}]/.test(lines[j])) break;
      if (!t) continue;
      end = j;
    }
    out.push({
      name: marks[k].name,
      kind: marks[k].kind,
      startLine: start + 1,
      endLine: end + 1,
      signature: lines[start].replace(/\s+/g, " ").trim().slice(0, 160),
    });
  }
  return out;
}

/* ── public entry ─────────────────────────────────────────────────────── */
const PY_RE = /\.py$/i;
const JS_RE = /\.(js|mjs|cjs|jsx|ts|tsx)$/i;

/** هل المصير يحتوي ERROR nodes؟ null = لا محرك/امتداد غير مدعوم (البوابة
 *  تتخطى الفحص) — يقارن قبل/بعد التعديل حتى لا يعاقب ملفاً كان معطوباً
 *  أصلاً. يتشارك cache الفهرس: لو نفس المحتوى اتparse للتو في indexFile
 *  بيرجع النتيجة المخزّنة بدل parse ثانٍ (semantic-edit كان بيعمل 3). */
export async function syntaxBroken(absPath: string, source: string): Promise<boolean | null> {
  const ext = path.extname(absPath);
  const lang: "py" | "js" | null = PY_RE.test(ext) ? "py" : JS_RE.test(ext) ? "js" : null;
  if (!lang) return null;
  if (!source.trim()) return false;
  const parsers = await wasmParsers();
  if (!parsers || !parsers[lang]) return null;
  const hash = contentHash(source);
  const cached = indexCache.get(absPath);
  if (cached && cached.hash === hash) {
    if (cached.hadError !== undefined) return cached.hadError;
  }
  try {
    const tree = parsers[lang].parse(source);
    const broken = tree.rootNode.hasError;
    tree.delete?.(); // deep audit P2: never pin the WASM heap with a discarded tree
    if (cached && cached.hash === hash) cached.hadError = broken; // fill in for regex-indexed entries
    return broken;
  } catch {
    return null;
  }
}

/* ── parse memoization (deep audit P2) ──
 * The index is the expensive artifact (WASM parse + tree walk); reading and
 * hashing the source is ~50× cheaper. Key each path by the hash of its
 * CONTENT — not by mtime: same-tick writes can alias (same size, same mtime
 * → stale line ranges). Content-hash keys make staleness impossible by
 * construction. Entries are LRU-capped so huge sessions can't grow it. */
const INDEX_CACHE_MAX = 96;
const indexCache = new Map<string, { hash: string; index: AstIndex; hadError?: boolean }>();

function contentHash(src: string): string {
  return createHash("sha256").update(src).digest("hex").slice(0, 24);
}

/** True when the file extension is supported by `ast_read` / `indexFile`. */
export function isAstSupportedPath(absPath: string): boolean {
  const ext = path.extname(absPath);
  return PY_RE.test(ext) || JS_RE.test(ext);
}

/** فهرس ملف واحد. null = امتداد غير مدعوم / ملف ثنائي. */
export async function indexFile(absPath: string, source?: string): Promise<AstIndex | null> {
  const ext = path.extname(absPath);
  const lang: "py" | "js" | null = PY_RE.test(ext) ? "py" : JS_RE.test(ext) ? "js" : null;
  if (!lang) return null;
  let src: string;
  try {
    src = source ?? fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
  if (!src.trim()) return { symbols: [], engine: "regex" };
  const hash = contentHash(src);
  const cached = indexCache.get(absPath);
  if (cached && cached.hash === hash) {
    indexCache.delete(absPath); // LRU refresh
    indexCache.set(absPath, cached);
    return cached.index;
  }
  // line lookup: one O(n) pass builds the offset table, each query is a
  // binary search — the old per-call slice+split cost O(symbols × filesize).
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineOf = (idx: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (lineStarts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  let result: AstIndex | null = null;
  let hadError: boolean | undefined; // recorded for the syntax gate — a successful wasm parse answers syntaxBroken without a second parse
  const parsers = await wasmParsers();
  if (parsers && parsers[lang]) {
    try {
      const tree = parsers[lang].parse(src);
      try {
        hadError = tree.rootNode.hasError;
        const out: AstSymbol[] = [];
        if (lang === "py") walkPython(src, tree.rootNode, out, null, lineOf);
        else walkJs(src, tree.rootNode, out, null, lineOf);
        if (out.length) result = { symbols: out, engine: "ast" };
      } finally {
        tree.delete?.(); // deep audit P2: the tree pins WASM heap until GC — free it now
      }
    } catch {
      /* wasm parse failure → regex fallback below */
    }
  }
  if (!result) result = { symbols: indexWithRegex(src, lang), engine: "regex" };
  if (indexCache.size >= INDEX_CACHE_MAX) {
    indexCache.delete(indexCache.keys().next().value as string); // evict oldest
  }
  indexCache.set(absPath, { hash, index: result, hadError });
  return result;
}
