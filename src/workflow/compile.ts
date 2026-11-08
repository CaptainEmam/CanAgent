/* DYNAMIC WORKFLOWS — the compiler half.
 *
 * A workflow script is plain TypeScript with a final `return`. Before anything
 * runs it is (1) typechecked against the facade declarations with the SAME
 * vendored compiler that builds CanAgent itself, (2) rewritten so every
 * `ask<T>(...)` / `hole<T>(...)` type argument travels to the runtime as an
 * extra string argument carrying the interface NAME (the runtime looks the
 * interface's source up in the interfaces table — that is how a subagent
 * learns the shape it must answer), and (3) transpiled to CommonJS for the vm
 * sandbox in ./engine.ts.
 *
 * Diagnostics come back 1-based against the USER's line numbers: the wrapper
 * this module adds is a known constant number of lines and is mapped back. */
"use strict";

import fs from "node:fs";
import path from "node:path";

/* Vendored compiler resolution: the durable .tools copy FIRST (documented in
 * canagent.cmd — node_modules has rotted here repeatedly and this machine
 * builds with the vendored compiler), then a normal node_modules install.
 * Loaded dynamically: the namespace is `any`-typed because the package may
 * not exist under node_modules for the static import type to resolve. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type TsApi = any;
let TS_LIB_DIR: string | null = null;
function loadTs(): TsApi {
  const candidates: Array<[string, string | null]> = [
    [path.join(__dirname, "..", "..", ".tools", "typescript", "lib", "typescript.js"),
     path.join(__dirname, "..", "..", ".tools", "typescript", "lib")],
    ["typescript", null],
  ];
  for (const [c, libDir] of candidates) {
    try {
      const m = require(c);
      if (m && m.createProgram) {
        TS_LIB_DIR = libDir ?? path.dirname(require.resolve("typescript"));
        return m as TsApi;
      }
    } catch { /* next candidate */ }
  }
  throw new Error("TypeScript compiler not found (node_modules/typescript or .tools/typescript)");
}

/* Lib files are requested by BARE name ("lib.es2022.d.ts") when a custom
 * compiler host serves the roots — the default host only resolves the FULL
 * path. Cache the parsed lib sources across compilations (they never change;
 * this halves every later compile). */
const libCache = new Map<string, any>();
function libSource(ts: TsApi, fileName: string, languageVersion: any): any {
  if (!TS_LIB_DIR) return undefined;
  const p = path.join(TS_LIB_DIR, fileName);
  const hit = libCache.get(p);
  if (hit) return hit;
  try {
    if (!fs.existsSync(p)) return undefined;
    const sf = ts.createSourceFile(p, fs.readFileSync(p, "utf8"), languageVersion, true);
    libCache.set(p, sf);
    return sf;
  } catch { return undefined; }
}

export interface WorkflowDiagnostic {
  file: string;
  line: number;
  col: number;
  message: string;
  code?: number;
}

export interface CompiledWorkflow {
  /** CommonJS JavaScript of the wrapped script (null when diagnostics exist). */
  js: string | null;
  diagnostics: WorkflowDiagnostic[];
  /** Interface name → its full source text (the schema a subagent reads). */
  interfaces: Record<string, string>;
}

/* The wrapper. PREFIX adds exactly PREFIX_LINES newlines before the user code
 * so every user line shifts by that constant, mapped back in mapDiag. */
const PREFIX_LINES = 2;
// IIFE wrapper: the transpiled module's LAST statement is the call, so the
// vm completion value IS the main promise the engine awaits (a plain
// function declaration would only define it and the run would "complete"
// with undefined — live RCA of the first e2e failure).
const WRAP_PREFIX = "export {};\n(async (): Promise<unknown> => {";
const WRAP_SUFFIX = "\n})();";

export function compileWorkflow(
  source: string,
  opts: { facadeDts: string; virtualName?: string; forbid?: readonly string[] },
): CompiledWorkflow {
  const ts: TsApi = loadTs();
  const virtualName = opts.virtualName ?? "__workflow.ts";
  const wrapped = `${WRAP_PREFIX}\n${source}${WRAP_SUFFIX}`;
  const userStart = WRAP_PREFIX.length + 1; // first char of the user's code
  const userEnd = wrapped.length - WRAP_SUFFIX.length;

  const facadeName = "__workflow_facade.d.ts";
  const options: any = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    noEmit: true,
    skipLibCheck: true,
    // NOTE: no `lib` option — the target's default full lib loads by FULL
    // path through the default host; the bare-name form of the `lib` array
    // is never served by a custom host and silently leaves Promise/PromiseLike
    // undefined (live RCA: await did not unwrap ask's thenable). The DOM
    // globals that full lib brings (e.g. Node) are why the facade's ask
    // thenable is named WorkflowNode instead of Node.
  };
  const sourceFile: any = ts.createSourceFile(virtualName, wrapped, ts.ScriptTarget.ES2022, /*setParentNodes*/ true);
  const facadeFile: any = ts.createSourceFile(facadeName, opts.facadeDts, ts.ScriptTarget.ES2022, true);
  const defaultHost: any = ts.createCompilerHost(options, true);
  const host: any = {
    ...defaultHost,
    getSourceFile: (fileName: any, languageVersion: any, onError: any, shouldCreate: any) => {
      if (fileName === virtualName) return sourceFile;
      if (fileName === facadeName) return facadeFile;
      if (/^lib\.[a-z0-9.]+\.d\.ts$/.test(fileName) && !path.isAbsolute(fileName)) {
        const sf = libSource(ts, fileName, languageVersion);
        if (sf) return sf;
      }
      return defaultHost.getSourceFile(fileName, languageVersion, onError, shouldCreate);
    },
    fileExists: (f: any) => f === virtualName || f === facadeName || defaultHost.fileExists(f),
    readFile: (f: any) => (f === virtualName ? wrapped : f === facadeName ? opts.facadeDts : defaultHost.readFile(f)),
  };

  // BOTH files are roots: the facade is a global-ambient d.ts, so adding it
  // as a root is what makes agent()/world/phase/... visible to the script.
  const program: any = ts.createProgram([virtualName, facadeName], options, host);

  const diagnostics: any[] = [];
  const inUserCode = (pos: number): boolean => pos >= userStart && pos <= userEnd;
  const mapDiag = (d: any): void => {
    const f = d.file;
    if (!f) return;
    if (f.fileName === facadeName) {
      // an error in OUR facade is an engine bug — surface it distinctly so it
      // is never misread as the author's fault
      const { line, character } = f.getLineAndCharacterOfPosition(d.start ?? 0);
      diagnostics.push({ file: facadeName, line: line + 1, col: character + 1, message: `[facade] ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`, code: d.code });
      return;
    }
    if (f.fileName !== virtualName) return;
    const pos = d.start ?? 0;
    if (!inUserCode(pos)) return; // wrapper noise (the implicit return etc.)
    const { line, character } = f.getLineAndCharacterOfPosition(pos);
    diagnostics.push({
      file: opts.virtualName ?? "workflow.ts",
      line: Math.max(1, line + 1 - PREFIX_LINES),
      col: character + 1,
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      code: d.code,
    });
  };
  for (const d of program.getSyntacticDiagnostics(sourceFile)) mapDiag(d);
  for (const d of program.getSemanticDiagnostics(sourceFile)) mapDiag(d);

  // Authoring rules beyond the typechecker: no imports/exports in the user
  // range; (snippets only) identifiers that do not exist there.
  const forbidden = opts.forbid ?? [];
  const namePositions = (node: any): boolean => {
    const p = node.parent;
    return (
      (ts.isPropertyAccessExpression(p) && p.name === node) ||
      (ts.isQualifiedName(p) && p.right === node) ||
      (ts.isPropertySignature(p) && p.name === node) ||
      (ts.isPropertyAssignment(p) && p.name === node) ||
      (ts.isMethodDeclaration(p) && p.name === node) ||
      (ts.isVariableDeclaration(p) && p.name === node) ||
      (ts.isFunctionDeclaration(p) && p.name === node) ||
      (ts.isParameter(p) && p.name === node) ||
      (ts.isInterfaceDeclaration(p) && p.name === node) ||
      (ts.isTypeAliasDeclaration(p) && p.name === node) ||
      (ts.isClassDeclaration(p) && p.name === node) ||
      (ts.isEnumDeclaration(p) && p.name === node) ||
      (ts.isImportSpecifier(p) && (p.propertyName === node || p.name === node)) ||
      (ts.isModuleDeclaration(p) && p.name === node)
    );
  };
  const walk = (node: any): void => {
    if (inUserCode(node.getStart(sourceFile))) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isExportAssignment(node)) {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        diagnostics.push({
          file: opts.virtualName ?? "workflow.ts",
          line: Math.max(1, line + 1 - PREFIX_LINES),
          col: character + 1,
          message: ts.isImportDeclaration(node)
            ? "imports are not allowed in a workflow — everything you need is the facade"
            : "export is not allowed — the workflow's output is its final return",
        });
      }
      if (forbidden.length && ts.isIdentifier(node) && forbidden.includes(node.text) && !namePositions(node)) {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        diagnostics.push({
          file: opts.virtualName ?? "snippet.ts",
          line: Math.max(1, line + 1 - PREFIX_LINES),
          col: character + 1,
          message: `"${node.text}" is not available here — a snippet has args, run, log, files/git, world.run, channel and future only`,
        });
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(sourceFile);

  // ── STRUCTURAL ANALYZER (2026-11-06): the authoring rules §16.3 enforces
  // at COMPILE time, so an author bug is refused before anything runs. ──
  diagnostics.push(...analyzeStructure(ts, sourceFile, userStart, userEnd, opts.virtualName ?? "workflow.ts", PREFIX_LINES, (opts.forbid ?? []).length > 0));

  const interfaces = collectInterfaces(ts, sourceFile);

  if (diagnostics.length) return { js: null, diagnostics, interfaces };

  // ask<T>(x) / hole<T>(x) → ask(x, "T") / hole(x, "T", …): the type argument
  // travels to the runtime as the schema name.
  const transformer = (ctx: any): any => {
    const visit = (node: any): any => {
      const calleeName = (e: any): string | null =>
        ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name) ? e.name.text : null;
      if (
        ts.isCallExpression(node) && node.typeArguments && node.typeArguments.length === 1 &&
        ["ask", "hole"].includes(calleeName(node.expression) ?? "")
      ) {
        const tName = node.typeArguments[0].getText().trim();
        // RECURSE into the arguments BEFORE appending the schema name: the
        // matched call is often hole<T>(…, async () => { … }) and its body
        // callback may hold its own ask<U> calls — returning the updated node
        // without visiting them silently dropped their rewrites (live RCA:
        // the hole-fill test's writer.ask<GuideOut> never got "GuideOut").
        const visited = node.arguments.map((a: any) => ts.visitEachChild(a, visit, ctx));
        return ctx.factory.updateCallExpression(
          node,
          node.expression,
          undefined,
          [...visited, ctx.factory.createStringLiteral(tName)],
        );
      }
      return ts.visitEachChild(node, visit, ctx);
    };
    return (sf: any) => ts.visitNode(sf, visit);
  };
  const transformed = ts.transform(sourceFile, [transformer]).transformed[0];
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const printed = printer.printFile(transformed);
  // The wrapper's `export {};` only marks the file as a module for the
  // typecheck (top-level await). Drop it before transpiling — CommonJS would
  // otherwise emit Object.defineProperty(exports, …) and the sandbox has no
  // exports object.
  const printable = printed.replace(/^export \{\};\r?\n/, "");

  const js = ts.transpileModule(printable, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;

  return { js, diagnostics, interfaces };
}

/** Interface name → its exact source text (JSDoc included — the doc comments
 *  become the field descriptions a subagent reads). */
function collectInterfaces(ts: TsApi, sf: any): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (node: any): void => {
    if (ts.isInterfaceDeclaration(node)) {
      const start = node.getStart(sf);
      const jsdocs = node.jsDoc as any[] | undefined;
      const from = jsdocs && jsdocs.length ? jsdocs[0].getStart(sf) : start;
      out[node.name.text] = sf.text.slice(from, node.end).trim();
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Read a script from disk (a draft file a previous result named). */
export function readScriptFile(p: string): string {
  return fs.readFileSync(p, "utf8");
}

/* ── structural analyzer ─────────────────────────────────────────────── */

const ARRAY_CALLBACK_METHODS = new Set(["map", "forEach", "filter", "flatMap", "some", "every", "find", "findIndex", "reduce", "reduceRight", "sort"]);
const PRESET_KINDS = new Set(["chart", "table", "metrics", "board"]);

function calleeText(ts: TsApi, e: any): string {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) {
    const base = calleeText(ts, e.expression);
    // PropertyAccess has NO .text — the member name lives on e.name
    // (live RCA: e.text was undefined, silently killing every member-based
    // analyzer rule: world.run literal, artifact ids, .ask coverage)
    return base ? base + "." + e.name.text : e.name.text;
  }
  return "";
}

function isStringLiteralNode(ts: TsApi, n: any): boolean {
  return n && ts.isStringLiteral(n);
}

/** Is `node` lexically inside a callback argument of an array method
 *  (map/forEach/filter/…)? Those run per item and re-enter — holes and
 *  phase markers are illegal there (§15, §8). */
function insideArrayMethodCallback(ts: TsApi, node: any): boolean {
  let p: any = node.parent;
  while (p) {
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) &&
        ARRAY_CALLBACK_METHODS.has(p.expression.name.text)) {
      let q: any = node;
      while (q && q !== p) {
        if (q.parent === p && p.arguments.includes(q)) return true;
        q = q.parent;
      }
    }
    p = p.parent;
  }
  return false;
}

/** Inside a loop / branch / any function other than the main wrapper? Preset
 *  artifacts must be declared once at the top level (§10). */
function insideLoopBranchOrCallback(ts: TsApi, node: any, userStart: number): boolean {
  let p: any = node.parent;
  while (p) {
    if (ts.isForStatement(p) || ts.isForOfStatement(p) || ts.isForInStatement(p) ||
        ts.isWhileStatement(p) || ts.isDoStatement(p) || ts.isConditionalExpression(p) ||
        ts.isIfStatement(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)) return true;
    if (ts.isArrowFunction(p)) {
      const sf: any = node.getSourceFile ? node.getSourceFile() : undefined;
      if (sf && p.getStart(sf) < userStart) { p = p.parent; continue; } // the main wrapper
      return true;
    }
    if (ts.isCallExpression(p)) {
      let q: any = node;
      while (q && q !== p) {
        if (q.parent === p && p.arguments.includes(q)) return true;
        q = q.parent;
      }
    }
    p = p.parent;
  }
  return false;
}

/** Any ask / askUser / world.run call within a node subtree (lexical coverage check). */
function subtreeHasAskOrWorld(ts: TsApi, node: any): boolean {
  let found = false;
  const visit = (n: any): void => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const t = calleeText(ts, n.expression);
      if (t === "ask" || t.endsWith(".ask") || t === "askUser" || t === "world.run") { found = true; return; }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function analyzeStructure(
  ts: TsApi,
  sourceFile: any,
  userStart: number,
  userEnd: number,
  virtualName: string,
  prefixLines: number,
  snippetMode: boolean,
): any[] {
  const diags: any[] = [];
  const inUser = (n: any): boolean => n.getStart(sourceFile) >= userStart && n.getStart(sourceFile) <= userEnd;
  const pos = (n: any) => {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(n.getStart(sourceFile));
    return { file: virtualName, line: Math.max(1, line + 1 - prefixLines), col: character + 1 };
  };
  const diag = (n: any, message: string): void => { if (inUser(n)) diags.push({ ...pos(n), message }); };

  const agentNames = new Map<string, any>();
  const holeNames = new Map<string, any>();
  let phaseCount = 0;

  const visit = (node: any): void => {
    // RECURSE ALWAYS: the wrapper nodes are outside the user range but the
    // user code lives inside them — only the DIAGNOSTIC is range-filtered
    if (inUser(node)) {
    if (ts.isCallExpression(node)) {
      const callee = calleeText(ts, node.expression);
      // world.run: the command must be a compile-time literal (§16.3)
      if (callee === "world.run") {
        if (!node.arguments.length || !isStringLiteralNode(ts, node.arguments[0])) {
          diag(node, "world.run: the command must be a compile-time string literal — interpolate runtime values into the args array, never into the command");
        }
      }
      // report(item, tag): the artifact tag must be a literal
      if (callee === "report" && node.arguments.length >= 2 && !isStringLiteralNode(ts, node.arguments[1])) {
        diag(node.arguments[1], "report: the artifactId tag must be a compile-time string literal naming a declared preset");
      }
      // artifact.*: id literal; presets declared at the top level only
      if (callee.startsWith("artifact.")) {
        const kind = callee.slice("artifact.".length);
        if (!node.arguments.length || !isStringLiteralNode(ts, node.arguments[0])) {
          diag(node, "artifact." + kind + ": the id must be a compile-time string literal ([A-Za-z0-9_.-], max 64 chars)");
        } else {
          const idVal = node.arguments[0].text;
          if (!/^[A-Za-z0-9_.-]{1,64}$/.test(idVal)) diag(node.arguments[0], 'artifact id "' + idVal + '" must be 1-64 characters of [A-Za-z0-9_.-]');
        }
        if (PRESET_KINDS.has(kind) && insideLoopBranchOrCallback(ts, node, userStart)) {
          diag(node, "artifact." + kind + ": preset artifacts are declared ONCE at the top level — never inside a loop, callback or branch");
        }
      }
      // agent(): literal duplicate names fail the run — refuse at compile
      if (callee === "agent" && node.arguments.length >= 1 && isStringLiteralNode(ts, node.arguments[0])) {
        const nm = node.arguments[0].text;
        if (nm) {
          if (agentNames.has(nm)) {
            diag(node.arguments[0], 'a subagent named "' + nm + '" is created twice — a literal duplicate fails the run; give fan-out members computed names');
          } else agentNames.set(nm, node);
        }
      }
      // hole(): typed, literal unique name, awaited inline, never in a fan-out callback
      if (callee === "hole") {
        if (!node.typeArguments || !node.typeArguments.length) {
          diag(node, "hole: an explicit type argument is required — hole<T>(...)");
        }
        if (!node.arguments.length || !isStringLiteralNode(ts, node.arguments[0])) {
          diag(node, "hole: the name must be a compile-time string literal");
        } else {
          const nm = node.arguments[0].text;
          if (!nm.trim() || nm.length > 128) diag(node.arguments[0], "hole: the name must be non-empty and at most 128 characters");
          else if (holeNames.has(nm)) diag(node.arguments[0], 'hole name "' + nm + '" is used twice — a hole is a phase; every hole needs its own name');
          else holeNames.set(nm, node);
        }
        if (!ts.isAwaitExpression(node.parent)) {
          diag(node, "hole: the call must be awaited — await hole<T>(...) (a tail hole returns it: return await hole<T>(...))");
        } else if (!ts.isExpressionStatement(node.parent.parent) && !ts.isReturnStatement(node.parent.parent)) {
          diag(node, "hole: written inline as its own statement (or return await hole<T>(...))");
        }
        if (insideArrayMethodCallback(ts, node)) {
          diag(node, "hole: never inside an array-method fan-out callback — the fill would be owed while the items already run");
        }
      }
      // phase(): literal name; every phase contains at least one ask/world.run
      if (callee === "phase") {
        phaseCount++;
        if (!node.arguments.length || !isStringLiteralNode(ts, node.arguments[0])) {
          diag(node, "phase: the name must be a compile-time string literal");
        } else {
          const nm = node.arguments[0].text;
          if (!nm.trim()) diag(node.arguments[0], "phase: the name cannot be empty");
          else if (holeNames.has(nm)) diag(node.arguments[0], 'phase name "' + nm + '" collides with a hole name — a hole is a phase');
          // coverage: the marker claims the REST of its enclosing block —
          // that remainder must contain at least one ask or world.run
          let stmt: any = node;
          while (stmt.parent && !ts.isBlock(stmt) && !ts.isSourceFile(stmt)) stmt = stmt.parent;
          let covered = false;
          if (ts.isBlock(stmt) || ts.isSourceFile(stmt)) {
            const startIdx = stmt.statements.findIndex((st: any) => st.getStart(sourceFile) >= node.getStart(sourceFile));
            for (let i = startIdx; i < stmt.statements.length && !covered; i++) {
              covered = subtreeHasAskOrWorld(ts, stmt.statements[i]);
            }
          }
          if (!covered) diag(node, "phase: every phase must contain at least one subagent ask or one world.run — plain logic is not a stage");
        }
      }
    }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  // phases are REQUIRED (§8): a script without a single marker shows the
  // user no progress graph at all. Snippets (the eval bench) are exempt.
  if (phaseCount === 0 && !snippetMode && userEnd > userStart) {
    diags.push({ file: virtualName, line: 1, col: 1, message: "phase: phases are required — cover the script's stages with phase(\"...\") markers, each containing an ask or a world.run" });
  }
  return diags;
}
