/* ROADMAP 1.2 — numbered read + line-number contamination catch.
 * The read tool already numbered lines; the NEW mechanical bits: the
 * contamination hint when the model copies `   N: ` into oldString, and
 * offset-aware absolute numbering. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { TOOLS } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const readTool = TOOLS.find((t) => t.spec.name === "read");
const editTool = TOOLS.find((t) => t.spec.name === "edit");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-ln-"));
const ctx = { cwd, approve: async () => true, status: () => {} };

(async () => {
  // (a) numbering: absolute numbers, offset-aware
  const body = Array.from({ length: 60 }, (_, i) => `line ${i + 1} content`).join("\n") + "\n";
  fs.writeFileSync(path.join(cwd, "app.py"), body, "utf8");
  const r1 = await readTool.run({ path: "app.py" }, ctx);
  assert(/^    1: line 1 content$/m.test(r1.output), "read: line 1 numbered `    1:`");
  assert(r1.output.includes("   60: line 60 content"), "read: line 60 numbered");
  const r2 = await readTool.run({ path: "app.py", offset: 50, limit: 5 }, ctx);
  assert(/   50: line 50 content/m.test(r2.output) && !/   49: /m.test(r2.output), "read: offset numbering stays ABSOLUTE (50 not 1)");
  assert(/showing lines 50-54 of 61 total/.test(r2.output), "read: range footer intact (trailing newline counts)");

  // (b) a normal (clean) edit still works
  const ok = await editTool.run({ path: "app.py", oldString: "line 10 content", newString: "line 10 EDITED" }, ctx);
  assert(fs.readFileSync(path.join(cwd, "app.py"), "utf8").includes("line 10 EDITED"), "edit: clean edit applies");

  // (c) CONTAMINATION: oldString copied WITH the `   N: ` prefix → targeted hint
  let msg = "";
  try {
    await editTool.run(
      { path: "app.py", oldString: "    10: line 10 EDITED\n    11: line 11 content", newString: "x" },
      ctx,
    );
  } catch (e) { msg = e.message; }
  assert(msg.includes("LINE NUMBERS") && msg.includes("decoration"), "contamination: targeted hint names the disease");
  assert(!msg.includes("whitespace matters"), "contamination: generic hint suppressed when the disease is known");
  // and the file is untouched by the failed edit
  const after = fs.readFileSync(path.join(cwd, "app.py"), "utf8");
  assert(after.includes("line 10 EDITED"), "contamination: failed edit left the file intact");

  // (d) descriptions teach the contract
  assert(readTool.spec.description.includes("NEVER part of the file"), "desc: read spec warns about the decoration");
  assert(editTool.spec.parameters.oldString.includes("no line-number prefixes"), "desc: edit spec warns on oldString");

  console.log(fail === 0 ? `\nLINE-NUM TESTS: ${pass} PASS / 0 FAIL` : `\nLINE-NUM TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
