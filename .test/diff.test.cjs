/* harness for the unified diff engine */
const { diffForEdit, diffForWrite } = require("../dist/diff.js");
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);
const dump = (m) => m.diff.map(r => {
  if (r.k === "sep") return `  ⋯ ${r.t}`;
  return `  ${r.k === "add" ? "+" : r.k === "del" ? "-" : " "} o=${r.o ?? "-"} n=${r.n ?? "-"} | ${r.t}`;
}).join("\n");

// edit: small function replace inside a bigger file context
const old = ["function flushAssistant() {", "  if (assistantBuf) {", "    const raw = getX();"];
const neu = ["function flushAssistant(asNarration) {", "  if (assistantBuf) {", "    const raw = getY();", "    use(raw);"];
const m1 = diffForEdit(old.join("\n"), neu.join("\n"), 566, 566);
assert(m1.del === 2 && m1.add === 3, `edit counts (+3 −2) got (+${m1.add} −${m1.del})`);
console.log(dump(m1));

// write: brand-new file → all adds numbered from 1
const m2 = diffForWrite("one\ntwo\nthree\n");
assert(m2.add === 4 && m2.diff.length === 4 && m2.created && m2.diff[0].n === 1, "write new file (incl. trailing newline)");

// write: overwrite — context lines kept
const a = "line1\nline2\nline3\nline4\nkeepA\nkeepB\nkeepC\nend".split("\n").join("\n");
const bTxt = "line1\nline2\nCHANGED\nline4\nkeepA\nkeepB\nkeepC\nend";
const m3 = diffForWrite(bTxt, a);
assert(m3.del === 1 && m3.add === 1, `overwrite (+${m3.add} −${m3.del})`);
console.log(dump(m3));

// collapse: unchanged run ≥ 7 lines becomes a sep row
const bigOld = Array.from({ length: 20 }, (_, i) => "same" + i).join("\n");
const bigNew = bigOld.replace("same5", "CHANGED").replace("same15", "ALSO");
const m4 = diffForWrite(bigNew, bigOld);
const seps = m4.diff.filter(r => r.k === "sep").length;
assert(seps >= 1 && m4.add === 2 && m4.del === 2, `collapse (seps=${seps})`);
console.log(dump(m4));
