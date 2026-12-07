/* AST INDEXER + ast_read — Tree-Sitter phase 1 (read-only, ADR-003 gap #2).
 * يثبت: الفهرسة الدلالية (أسماء/أنواع/نطاقات/تواقيع) بايثون وJS، أداة
 * ast_read (TOC + قراءة رمز محدد)، الـ regex fallback (نشر dist بلا
 * node_modules)، والتسجيل في TOOLS. */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { indexFile, indexWithRegex } = require("../dist/tools/ast-indexer.js");
const { TOOLS, toolSpecifications } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-ast-"));
const ctx = { cwd: WS, approve: async () => true, requestApproval: async () => true, status() {} };

const PY_SAMPLE = `import os

def top_fn(a, b):
    return a + b

class Calculator:
    def __init__(self):
        self.n = 0

    def add(self, x):
        self.n += x
        return self.n

def other():
    pass
`;
const JS_SAMPLE = `function compute(a) {
  return a * 2;
}

class Widget {
  render() {
    return 1;
  }
}
`;

(async () => {
  /* ── (a) python AST indexing ── */
  const pyPath = path.join(WS, "sample.py");
  fs.writeFileSync(pyPath, PY_SAMPLE, "utf8");
  const idx = await indexFile(pyPath);
  assert(idx.engine === "ast", "ast a0) tree-sitter engine active (wasm loaded)");
  const names = idx.symbols.map((s) => `${s.kind}:${s.name}`);
  assert(names.includes("function:top_fn"), "ast a1) module-level function found");
  assert(names.includes("class:Calculator"), "ast a2) class found");
  assert(names.includes("method:Calculator.__init__") && names.includes("method:Calculator.add"), "ast a3) methods class-prefixed");
  const add = idx.symbols.find((s) => s.name === "Calculator.add");
  assert(add.startLine === 10 && add.endLine === 12, "ast a4) exact line range (10-12)");
  assert(add.signature.includes("def add(self, x)"), "ast a5) signature extracted");

  /* ── (b) javascript AST indexing ── */
  const jsPath = path.join(WS, "widget.js");
  fs.writeFileSync(jsPath, JS_SAMPLE, "utf8");
  const jidx = await indexFile(jsPath);
  assert(jidx.symbols.some((s) => s.kind === "function" && s.name === "compute"), "ast b1) JS function found");
  assert(jidx.symbols.some((s) => s.kind === "class" && s.name === "Widget"), "ast b2) JS class found");
  assert(jidx.symbols.some((s) => s.kind === "method" && s.name === "Widget.render"), "ast b3) JS method found");

  /* ── (c) regex fallback (zero-dep deployment path) ── */
  const fidx = indexWithRegex(PY_SAMPLE, "py");
  assert(fidx.some((s) => s.name === "top_fn" && s.kind === "function"), "fallback c1) python module function");
  assert(fidx.some((s) => s.name === "Calculator" && s.kind === "class"), "fallback c2) python class");
  assert(fidx.some((s) => s.name === "Calculator.add" && s.kind === "method"), "fallback c3) python method class-prefixed");
  const fjs = indexWithRegex(JS_SAMPLE, "js");
  assert(fjs.some((s) => s.name === "compute" && s.kind === "function"), "fallback c4) js function");

  /* ── (d) ast_read tool: TOC + symbol read ── */
  const astRead = TOOLS.find((t) => t.spec.name === "ast_read");
  assert(!!astRead, "tool d0) ast_read registered in TOOLS");
  assert(toolSpecifications().includes("ast_read"), "tool d0b) ast_read advertised in toolSpecifications");
  const toc = await astRead.run({ path: pyPath }, ctx);
  assert(toc.output.includes("engine=ast"), "tool d1) TOC reports the engine");
  assert(toc.output.includes("Calculator.add"), "tool d2) TOC lists methods");
  const sym = await astRead.run({ path: pyPath, symbol: "Calculator.add" }, ctx);
  assert(sym.output.includes("lines 10-12"), "tool d3) symbol read reports the exact range");
  assert(sym.output.includes("self.n += x") && !sym.output.includes("def top_fn"), "tool d4) symbol read returns ONLY that body (huge-file targeting)");
  const miss = sym2 = await astRead.run({ path: pyPath, symbol: "doesNotExist" }, ctx).then(() => null, (e) => e);
  assert(miss && String(miss.message).includes("doesNotExist") && String(miss.message).includes("Available symbols"), "tool d5) unknown symbol → helpful error listing the TOC");
  const nf = await astRead.run({ path: "no-such.py" }, ctx).then(() => null, (e) => e);
  assert(nf && String(nf.message).includes("File not found"), "tool d6) missing file → clear bounce");
  const dirE = await astRead.run({ path: WS }, ctx).then(() => null, (e) => e);
  assert(dirE && String(dirE.message).includes("FILE path"), "tool d7) directory → clear bounce");

  /* ── (e) the steering text reaches the REAL system prompt ── */
  const { systemPrompt } = require("../dist/agent/prompt.js");
  const sp = systemPrompt(WS, "2026-11-14");
  assert(sp.includes("you MUST call ast_read FIRST to get the table of contents"), "prompt e1) the read description carries the ast_read-first directive into the system prompt");
  assert(sp.includes("THE primary tool for ANY file over 800 lines"), "prompt e2) the ast_read description carries the >800-lines primary-tool claim");
  assert(sp.includes("Do not read the whole large file"), "prompt e3) the whole-large-file prohibition is in the prompt");

  console.log(fail === 0 ? `\nAST INDEXER: ${pass} PASS / 0 FAIL` : `\nAST INDEXER: ${pass} PASS / ${fail} FAIL`);
  try { fs.rmSync(WS, { recursive: true, force: true }); } catch { /* best-effort */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("AST TEST ERROR:", e.stack); process.exit(1); });
