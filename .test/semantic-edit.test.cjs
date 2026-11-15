/* SEMANTIC EDIT — anchor-scoped replacement + syntax gate (behind cfg.semanticEdit).
 * يثبت:
 *  a) flag ON: oldString مكرر عالمياً لكنه فريد داخل الـ anchor → يعدل داخل
 *     الرمز فقط (الفئة الأخرى سليمة).
 *  b) anchor غير موجود → bounce بقائمة الرموز.
 *  c) oldString غير موجود داخل الـ anchor → bounce (حتى لو موجود خارجها —
 *     هذا هو المعنى: لا تعديل خارج النطاق).
 *  d) newString يكسر الـ syntax → bounce ولا شيء يُكتب (ملف نظيف أصلاً).
 *  e) flag OFF: السلوك القديم حرفياً (الازدواج العالمي → خطأ legacy).
 *  f) replaceAll داخل الـ anchor يعمل.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TOOLS } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const edit = TOOLS.find((t) => t.spec.name === "edit");
const WS = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-semedit-"));
const ctx = (semanticEdit) => ({
  cwd: WS,
  semanticEdit,
  approve: async () => true,
  requestApproval: async () => true,
  status() {},
});

const SAMPLE = `class Calculator:
    def compute(self, x):
        return x + 1

class Aux:
    def compute(self, x):
        return x + 1
`;
const pyPath = path.join(WS, "calc.py");
const reset = () => fs.writeFileSync(pyPath, SAMPLE, "utf8");
const readAll = () => fs.readFileSync(pyPath, "utf8");

(async () => {
  /* ── (a) flag ON: anchor-scoped edit inside Calculator only ── */
  reset();
  const r = await edit.run(
    { path: "calc.py", oldString: "return x + 1", newString: "return x + 10", anchor: "Calculator.compute" },
    ctx(true),
  );
  assert(r.output.includes("semantic edit") && r.output.includes("Calculator.compute"), "sem a1) anchor edit lands with the semantic note");
  const after = readAll();
  assert(after.split("return x + 10").length === 2, "sem a2) exactly ONE occurrence changed (the Calculator one)");
  assert(after.includes("class Aux:\n    def compute(self, x):\n        return x + 1"), "sem a3) Aux.compute is UNTOUCHED (scope isolation)");
  assert(after.split(String.fromCharCode(10)).filter((l) => l.trim() === "return x + 1").length === 1, "sem a4) Aux keeps its original line (exact-line count: 1 unchanged occurrence)");

  /* ── (b) anchor not found → bounce listing the TOC ── */
  const nf = await edit.run(
    { path: "calc.py", oldString: "return x + 1", newString: "return x + 10", anchor: "Rocket.launch" },
    ctx(true),
  ).then(() => null, (e) => e);
  assert(nf && String(nf.message).includes("ANCHOR NOT FOUND") && String(nf.message).includes("Calculator.compute"), "sem b) unknown anchor → ToolError listing available symbols");

  /* ── (c) oldString only exists OUTSIDE the anchor → bounce (scope law) ── */
  reset();
  const outside = await edit.run(
    { path: "calc.py", oldString: "return x + 2", newString: "return x + 20", anchor: "Calculator.compute" },
    ctx(true),
  ).then(() => null, (e) => e);
  assert(outside && String(outside.message).includes("ANCHOR EDIT FAILED"), "sem c) oldString absent inside the anchor → bounce");
  assert(readAll() === SAMPLE, "sem c2) nothing was modified");

  /* ── (d) syntax-breaking replacement → bounce, nothing written ── */
  const broken = await edit.run(
    { path: "calc.py", oldString: "return x + 1", newString: "return (x + 1", anchor: "Calculator.compute" },
    ctx(true),
  ).then(() => null, (e) => e);
  assert(broken && String(broken.message).includes("ANCHOR EDIT REFUSED (syntax)"), "sem d) syntax-breaking replacement → refused");
  assert(readAll() === SAMPLE, "sem d2) the file is untouched after the syntax bounce");

  /* ── (e) flag OFF: legacy behavior (global duplicate → legacy error) ── */
  reset();
  const legacy = await edit.run(
    { path: "calc.py", oldString: "return x + 1", newString: "return x + 10", anchor: "Calculator.compute" },
    ctx(false),
  ).then(() => null, (e) => e);
  assert(legacy && String(legacy.message).includes("occurs 2 times"), "sem e) flag OFF → legacy multi-match error (anchor ignored)");
  assert(readAll() === SAMPLE, "sem e2) legacy path modified nothing on ambiguity");

  /* ── (f) replaceAll inside the anchor only ── */
  const ra = await edit.run(
    { path: "calc.py", oldString: "return x + 1", newString: "return x + 10", anchor: "Calculator.compute", replaceAll: true },
    ctx(true),
  );
  assert(ra.output.includes("semantic edit"), "sem f) anchor replaceAll lands");
  const afterRa = readAll();
  assert(afterRa.split("return x + 10").length === 2 && afterRa.includes("return x + 1"), "sem f2) still scoped to Calculator only");

  /* ── (g) JS file: anchor works there too ── */
  const jsPath = path.join(WS, "widget.js");
  fs.writeFileSync(jsPath, "class Widget {\n  render() {\n    return 1;\n  }\n}\n", "utf8");
  const js = await edit.run(
    { path: "widget.js", oldString: "return 1;", newString: "return 42;", anchor: "Widget.render" },
    ctx(true),
  );
  assert(js.output.includes("semantic edit") && fs.readFileSync(jsPath, "utf8").includes("return 42;"), "sem g) JS anchor edit lands");

  /* ── (h) bare anchor matching 2 sibling methods → AMBIGUOUS, nothing edited
   *     (deep-dive P2: first-match-wins could silently edit Aux.compute) ── */
  reset();
  const amb = await edit.run(
    { path: "calc.py", oldString: "return x + 1", newString: "return x + 10", anchor: "compute" },
    ctx(true),
  ).then(() => null, (e) => e);
  assert(
    amb && String(amb.message).includes("ANCHOR AMBIGUOUS") &&
      String(amb.message).includes("Calculator.compute") && String(amb.message).includes("Aux.compute"),
    "sem h) bare duplicate anchor → ambiguity error listing BOTH candidates",
  );
  assert(readAll() === SAMPLE, "sem h2) nothing was modified on anchor ambiguity");

  console.log(fail === 0 ? `\nSEMANTIC EDIT: ${pass} PASS / 0 FAIL` : `\nSEMANTIC EDIT: ${pass} PASS / ${fail} FAIL`);
  try { fs.rmSync(WS, { recursive: true, force: true }); } catch { /* best-effort */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("SEMEDIT ERROR:", e.stack); process.exit(1); });
