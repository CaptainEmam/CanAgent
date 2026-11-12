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
  assert(readTool.spec.description.includes("[file: N lines total]"), "desc: read spec documents the metadata line");
  assert(readTool.spec.description.includes("AUTHORITATIVE"), "desc: metadata line is the authoritative count");

  // (e) METADATA LINE — one separate line, never numbered, always present
  assert(r1.output.includes("[file: 61 lines total]"), "read: metadata line states the total");
  assert(/^\[file: 61 lines total\]$/m.test(r1.output), "read: metadata is its OWN line (not numbered)");
  assert(!/^ *\d+: \[file:/m.test(r1.output), "read: metadata line is NOT part of the numbered block");
  // merged footer: metadata + range footer = ONE line
  assert(/^\[file: 61 lines total\] \(showing lines 50-54 of 61 total\)$/m.test(r2.output),
    "read: range footer merged INTO the metadata line (one line)");
  assert((r2.output.match(/\[file:/g) || []).length === 1, "read: exactly one metadata line (no duplicate footer)");

  // (f) WRITE/EDIT computed facts — "now N lines" after the save
  const writeTool = TOOLS.find((t) => t.spec.name === "write");
  const tenLines = Array.from({ length: 10 }, (_, i) => `row ${i + 1}`).join("\n");
  const w = await writeTool.run({ path: "twenty.py", content: tenLines }, ctx);
  assert(/\(now 10 lines\)/.test(w.output), "write: result reports `now N lines`");
  // 20-LINE ACCEPTANCE (≤4 rounds, no visual counting): edit adds 10 lines →
  // the edit RESULT ITSELF says "now 20 lines" — round 2 ends the task.
  const e20 = await editTool.run(
    { path: "twenty.py", oldString: "row 10", newString: "row 10\nrow 11\nrow 12\nrow 13\nrow 14\nrow 15\nrow 16\nrow 17\nrow 18\nrow 19\nrow 20" },
    ctx,
  );
  assert(/\(now 20 lines\)/.test(e20.output), "edit: result reports `now N lines` (20-line task ends on the edit round)");
  assert(fs.readFileSync(path.join(cwd, "twenty.py"), "utf8").split("\n").length === 20, "acceptance: file is exactly 20 lines after 2 tool rounds");

  // (g) METADATA-LINE CONTAMINATION → targeted hint (no generic fallback)
  let metaMsg = "";
  try {
    await editTool.run(
      { path: "app.py", oldString: "line 10 EDITED\n\n[file: 61 lines total]", newString: "x" },
      ctx,
    );
  } catch (e) { metaMsg = e.message; }
  assert(metaMsg.includes("METADATA LINE") && metaMsg.includes("NEVER part of the file"),
    "contamination: metadata line in oldString names the exact disease");
  assert(!metaMsg.includes("whitespace matters"), "contamination: generic hint suppressed for the metadata disease");

  console.log(fail === 0 ? `\nLINE-NUM TESTS: ${pass} PASS / 0 FAIL` : `\nLINE-NUM TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
