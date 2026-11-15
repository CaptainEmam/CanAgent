/* EDGE CASES (deep audit P2 — the thin spots the audit named):
 *   diff          → CRLF, unicode, empty content, old==new, >2600-line coarse path
 *   ast-indexer   → empty file, comments-only, syntax-error file, CRLF line ranges,
 *                   a genuine >300-line file, cache correctness (same-size rewrite)
 *   semantic-edit → anchor at file END, unicode content, CRLF file, pre-broken
 *                   syntax (gate must NOT punish an already-broken file) */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { diffForEdit, diffForWrite } = require("../dist/diff.js");
const { indexFile, syntaxBroken } = require("../dist/tools/ast-indexer.js");
const { TOOLS } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const edit = TOOLS.find((t) => t.spec.name === "edit");
const WS = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-edge-"));
const ctx = {
  cwd: WS,
  semanticEdit: true,
  approve: async () => true,
  requestApproval: async () => true,
  status() {},
};

(async () => {
  /* ═══════════ diff edge cases ═══════════ */
  {
    const same = diffForWrite("line1\nline2\n", "line1\nline2\n");
    assert(same.add === 0 && same.del === 0, "diff: old==new → zero add/del (no phantom changes)");

    const uni = diffForWrite("مرحبا بالعالم\nשלום\nこんにちは\n", undefined);
    assert(uni.created === true && uni.add === 4 &&
      uni.diff[0].t === "مرحبا بالعالم" && uni.diff[1].t === "שלום" && uni.diff[2].t === "こんにちは",
      "diff: unicode (Arabic/Hebrew/Japanese) survives row text intact (trailing \\n = its own empty row)");

    const crlf = diffForWrite("a\r\nb\r\nc\r\n", "a\r\nX\r\nc\r\n");
    assert(crlf.add === 1 && crlf.del === 1, "diff: CRLF input — one line replaced, no \\r phantom diffs");

    const emptied = diffForWrite("", "was here\n");
    assert(emptied.del >= 1 && emptied.add === 0, "diff: content erased → pure deletions, no NaN rows");
    assert(emptied.diff.every((r) => Number.isFinite(r.o ?? 0) && Number.isFinite(r.n ?? 0)), "diff: all row numbers finite on empty-new");

    const huge = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n");
    const coarse = diffForWrite(huge, huge.replace("line 2999", "line 2999 edited"));
    assert(coarse.add > 0 && coarse.del > 0, "diff: >2600-line file takes the coarse-replace path without crashing");
    assert(coarse.diff.length <= 700, "diff: row cap (700) holds on the huge file");

    const longLine = diffForWrite("x".repeat(50_000) + "\n", "x".repeat(49_000) + "y\n");
    assert(longLine.add === 1 && longLine.del === 1, "diff: single 50k-char lines diff as one row each");

    const ed = diffForEdit("return x + 1", "return x + 10", 5, 5);
    assert(ed && ed.diff.some((r) => r.o === 5 && r.k === "del") && ed.diff.some((r) => r.n === 5 && r.k === "add"),
      "diff/diffForEdit: tool-arg line numbers map onto file coordinates");
  }

  /* ═══════════ ast-indexer edge cases ═══════════ */
  {
    const emptyPy = path.join(WS, "empty.py");
    fs.writeFileSync(emptyPy, "", "utf8");
    assert((await indexFile(emptyPy))?.symbols.length === 0, "indexer: empty file → zero symbols, no crash");
    assert((await syntaxBroken(emptyPy, "")) === false, "indexer: empty source is not 'broken'");

    const comments = path.join(WS, "comments.py");
    fs.writeFileSync(comments, "# just a comment\n# another one\n", "utf8");
    const ci = await indexFile(comments);
    assert(ci && ci.symbols.length === 0, "indexer: comments-only file → zero symbols");

    const broken = path.join(WS, "broken.py");
    fs.writeFileSync(broken, "def f(:\n    pass\n", "utf8");
    assert((await syntaxBroken(broken, fs.readFileSync(broken, "utf8"))) === true,
      "indexer: syntax-error file → syntaxBroken true (the gate can see it)");
    const bi = await indexFile(broken);
    assert(bi && Array.isArray(bi.symbols), "indexer: a syntax-error file still yields a usable index (no throw)");

    const unterminated = path.join(WS, "unterm.py");
    fs.writeFileSync(unterminated, "x = \"never closed\n", "utf8");
    assert((await syntaxBroken(unterminated, fs.readFileSync(unterminated, "utf8"))) === true,
      "indexer: unterminated string detected as broken");

    const md = path.join(WS, "notes.md");
    fs.writeFileSync(md, "# heading\n", "utf8");
    assert((await indexFile(md)) === null && (await syntaxBroken(md, "# heading\n")) === null,
      "indexer: unsupported extension → null index + null gate (gate skipped, not failed)");

    /* CRLF: line ranges must still be 1-based and non-overlapping */
    const crlfPy = path.join(WS, "crlf.py");
    fs.writeFileSync(crlfPy, "def one():\r\n    return 1\r\n\r\ndef two():\r\n    return 2\r\n", "utf8");
    const crlfIdx = await indexFile(crlfPy);
    const one = crlfIdx?.symbols.find((s) => s.name === "one");
    const two = crlfIdx?.symbols.find((s) => s.name === "two");
    assert(one?.startLine === 1 && two?.startLine === 4, `indexer: CRLF file line ranges exact (one@1, two@4 — got ${one?.startLine}/${two?.startLine})`);
    assert(one && two && one.endLine < two.startLine, "indexer: CRLF symbol ranges don't overlap");

    /* >300-line real file + cache correctness (same-size rewrite aliasing) */
    const big = path.join(WS, "big.py");
    const gen = (last) => Array.from({ length: 400 }, (_, i) => `def fn_${i === 399 ? last : i}():\n    return ${i}\n`).join("\n");
    fs.writeFileSync(big, gen("a"), "utf8");
    const t0 = Date.now();
    const i1 = await indexFile(big);
    const parseMs = Date.now() - t0;
    assert(i1?.engine === "ast" && i1.symbols.length === 400, `indexer: 400-symbol file fully indexed via WASM (${parseMs}ms — sync cost bounded)`);
    assert(parseMs < 5000, "indexer: the >300-line parse stays sub-5s");

    const i2 = await indexFile(big);
    assert(JSON.stringify(i1) === JSON.stringify(i2), "indexer: repeat call (cache hit) returns an identical index");

    fs.writeFileSync(big, gen("b"), "utf8"); // SAME byte size, different content
    const i3 = await indexFile(big);
    assert(i3?.symbols.some((s) => s.name === "fn_b") && !i3.symbols.some((s) => s.name === "fn_a"),
      "indexer: same-size rewrite → index UPDATES (content-hash keys, no mtime aliasing)");
  }

  /* ═══════════ semantic-edit edge cases ═══════════ */
  {
    const readAll = (p) => fs.readFileSync(p, "utf8");

    /* anchor = LAST symbol in the file (file-end boundary) */
    const twoCls = path.join(WS, "two.py");
    fs.writeFileSync(twoCls, "class First:\n    def act(self):\n        return 1\n\nclass Last:\n    def act(self):\n        return 2\n", "utf8");
    const rLast = await edit.run(
      { path: "two.py", oldString: "return 2", newString: "return 20", anchor: "Last.act" },
      ctx,
    ).then(() => null, (e) => e);
    assert(rLast === null && readAll(twoCls).includes("return 20") && readAll(twoCls).includes("return 1\n"),
      "sem: anchor at the FILE END (last symbol) edits in scope, first class untouched");

    /* unicode content inside a scoped edit */
    const uniPy = path.join(WS, "uni.py");
    fs.writeFileSync(uniPy, "class حالات:\n    def فحص(self):\n        return \"الحالة الأولى\"\n", "utf8");
    const rUni = await edit.run(
      { path: "uni.py", oldString: "\"الحالة الأولى\"", newString: "\"الحالة الثانية\"", anchor: "حالات.فحص" },
      ctx,
    ).then(() => null, (e) => e);
    assert(rUni === null && readAll(uniPy).includes("الحالة الثانية"),
      "sem: unicode identifiers as anchor + unicode content in the replacement both work");

    /* CRLF file: the anchor law survives \r\n */
    const crlfPy = path.join(WS, "crlf_edit.py");
    fs.writeFileSync(crlfPy, "class A:\r\n    def go(self):\r\n        return 1\r\n\r\nclass B:\r\n    def go(self):\r\n        return 1\r\n", "utf8");
    const rCrlf = await edit.run(
      { path: "crlf_edit.py", oldString: "return 1", newString: "return 11", anchor: "B.go" },
      ctx,
    ).then(() => null, (e) => e);
    const crlfAfter = readAll(crlfPy);
    assert(rCrlf === null && crlfAfter.split("return 11").length === 2 && crlfAfter.includes("\r\n"),
      "sem: CRLF file — anchor-scoped edit lands, CRLF endings preserved");

    /* pre-broken syntax: the gate must NOT punish an already-broken file */
    const sick = path.join(WS, "sick.py");
    fs.writeFileSync(sick, "class Sick:\n    def go(self):\n        return (1\n", "utf8");
    const rSick = await edit.run(
      { path: "sick.py", oldString: "return (1", newString: "return 2", anchor: "Sick.go" },
      ctx,
    ).then(() => null, (e) => e);
    assert(rSick === null && readAll(sick).includes("return 2"),
      "sem: pre-broken file → gate skipped (before=null), the edit still applies");
  }

  fs.rmSync(WS, { recursive: true, force: true });
  console.log(`\nedge-cases: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e && (e.stack || e.message));
  process.exit(1);
});
