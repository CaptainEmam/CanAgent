/* ── PROJECT-WIDE SYMBOL NAVIGATION (find_symbol / find_references) ─────
 * Built on top of CanAgent's existing AST indexer (web-tree-sitter WASM +
 * SHA-256 content-hash LRU cache + regex fallback) and fast word-boundary
 * source scanning. Read-only, workspace-jailed, zero side effects, and safe
 * for parallel read-only batching. */

import fs from "node:fs";
import path from "node:path";
import { indexFile, type AstSymbol } from "./ast-indexer";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".venv",
  "venv",
  ".canagent",
  ".sessions",
  ".tools",
  "coverage",
]);

const AST_EXTS = new Set([".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);
const REF_EXTS = new Set([
  ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
  ".go", ".rs", ".java", ".kt", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".cs", ".rb", ".php", ".sql", ".sh", ".ps1",
]);

const MAX_FILES_SCAN = 600;
const MAX_FILE_BYTES = 512 * 1024;

export interface SymbolMatch {
  file: string;
  symbol: AstSymbol;
  score: number;
}

export interface ReferenceHit {
  file: string;
  line: number;
  text: string;
  category: "definition" | "import" | "usage";
}

function walkSourceFiles(rootDir: string, exts: Set<string>, limit = MAX_FILES_SCAN): string[] {
  const out: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  while (stack.length > 0 && out.length < limit) {
    const { dir, depth } = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= limit) break;
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name) && depth < 10) {
          stack.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
        }
      } else if (ent.isFile()) {
        if (exts.has(path.extname(ent.name).toLowerCase())) {
          out.push(path.join(dir, ent.name));
        }
      }
    }
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchScore(symbolName: string, query: string): number {
  const s = symbolName.toLowerCase();
  const q = query.toLowerCase();
  if (s === q) return 3;
  const leaf = s.split(".").pop() ?? s;
  if (leaf === q || s.endsWith(`.${q}`)) return 2;
  if (s.includes(q)) return 1;
  return 0;
}

/** Find symbol definitions (functions, classes, methods) across the workspace. */
export async function findSymbolsInWorkspace(
  searchRoot: string,
  cwd: string,
  query: string,
  kind?: string,
  maxResults = 40,
): Promise<{ matches: SymbolMatch[]; filesScanned: number }> {
  const q = query.trim();
  const wantKind = kind ? kind.trim().toLowerCase() : "";
  const files = fs.statSync(searchRoot).isFile()
    ? [searchRoot]
    : walkSourceFiles(searchRoot, AST_EXTS, MAX_FILES_SCAN);

  const matches: SymbolMatch[] = [];
  let filesScanned = 0;

  for (const abs of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (stat.size > MAX_FILE_BYTES) continue;
    let src: string;
    try {
      src = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    filesScanned++;
    // Fast pre-filter: skip AST parse if the query token isn't in the file text
    const leafQuery = q.includes(".") ? (q.split(".").pop() ?? q) : q;
    if (leafQuery && !src.toLowerCase().includes(leafQuery.toLowerCase())) continue;

    const idx = await indexFile(abs, src);
    if (!idx) continue;
    const rel = path.relative(cwd, abs).replace(/\\/g, "/");
    for (const sym of idx.symbols) {
      if (wantKind && sym.kind !== wantKind) continue;
      const score = matchScore(sym.name, q);
      if (score > 0) {
        matches.push({ file: rel, symbol: sym, score });
      }
    }
  }

  matches.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.symbol.startLine - b.symbol.startLine);
  return { matches: matches.slice(0, maxResults), filesScanned };
}

function isCommentOnlyLine(trimmed: string): boolean {
  return (
    trimmed.startsWith("#") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("--")
  );
}

function classifyLine(trimmed: string, ident: string, isAstDefLine: boolean): "definition" | "import" | "usage" {
  if (isAstDefLine) return "definition";
  const esc = escapeRe(ident);
  if (
    /^(?:import\s|from\s+\S+\s+import\s|export\s+(?:\*|\{)[^;]*\bfrom\b)/.test(trimmed) ||
    new RegExp(`\\brequire\\s*\\([^)]*\\b${esc}\\b`).test(trimmed)
  ) {
    return "import";
  }
  if (
    new RegExp(
      `^(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:def|class|function|interface|type|enum|struct|trait|func)\\s+${esc}\\b`,
    ).test(trimmed)
  ) {
    return "definition";
  }
  return "usage";
}

/** Find definitions, imports, and call/usage references of a symbol across the workspace. */
export async function findReferencesInWorkspace(
  searchRoot: string,
  cwd: string,
  rawName: string,
  maxHits = 60,
): Promise<{ definitions: ReferenceHit[]; imports: ReferenceHit[]; usages: ReferenceHit[]; totalUsages: number; filesScanned: number }> {
  const trimmedQuery = rawName.trim();
  const ident = trimmedQuery.includes(".") ? (trimmedQuery.split(".").pop() ?? trimmedQuery) : trimmedQuery;
  const wordRe = new RegExp(`\\b${escapeRe(ident)}\\b`);

  const files = fs.statSync(searchRoot).isFile()
    ? [searchRoot]
    : walkSourceFiles(searchRoot, REF_EXTS, MAX_FILES_SCAN);

  const definitions: ReferenceHit[] = [];
  const imports: ReferenceHit[] = [];
  const usages: ReferenceHit[] = [];
  let totalUsages = 0;
  let filesScanned = 0;

  for (const abs of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (stat.size > MAX_FILE_BYTES) continue;
    let src: string;
    try {
      src = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    filesScanned++;
    if (!wordRe.test(src)) continue;

    // Collect AST definition lines for this symbol in AST-supported files
    const defLines = new Set<number>();
    if (AST_EXTS.has(path.extname(abs).toLowerCase())) {
      const idx = await indexFile(abs, src);
      if (idx) {
        for (const sym of idx.symbols) {
          if (matchScore(sym.name, trimmedQuery) >= 2 || matchScore(sym.name, ident) >= 2) {
            defLines.add(sym.startLine);
          }
        }
      }
    }

    const rel = path.relative(cwd, abs).replace(/\\/g, "/");
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      if (!wordRe.test(rawLine)) continue;
      const clean = rawLine.trim();
      if (!clean || isCommentOnlyLine(clean)) continue;
      const lineNum = i + 1;
      const cat = classifyLine(clean, ident, defLines.has(lineNum));
      const hit: ReferenceHit = {
        file: rel,
        line: lineNum,
        text: clean.length > 160 ? clean.slice(0, 157) + "…" : clean,
        category: cat,
      };
      if (cat === "definition") {
        if (definitions.length < 20) definitions.push(hit);
      } else if (cat === "import") {
        if (imports.length < 20) imports.push(hit);
      } else {
        totalUsages++;
        if (usages.length < maxHits) usages.push(hit);
      }
    }
  }

  return { definitions, imports, usages, totalUsages, filesScanned };
}
