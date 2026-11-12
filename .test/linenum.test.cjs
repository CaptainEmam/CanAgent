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
  assert(/showing lines 50-54 of 60 total/.test(r2.output), "read: range footer (readlines convention — trailing \\n does NOT add a line)");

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
  assert(r1.output.includes("[file: 60 lines total]"), "read: metadata line states the total");
  assert(/^\[file: 60 lines total\]$/m.test(r1.output), "read: metadata is its OWN line (not numbered)");
  assert(!/^ *\d+: \[file:/m.test(r1.output), "read: metadata line is NOT part of the numbered block");
  // merged footer: metadata + range footer = ONE line
  assert(/^\[file: 60 lines total\] \(showing lines 50-54 of 60 total\)$/m.test(r2.output),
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

  // (h) LINE-COUNT CONVENTION — "now N lines" / "[file: N lines total]" must
  // equal len(open(f).readlines()) in Python, and `wc -l` on every
  // \n-terminated file (wc -l inherently undercounts by one when the last
  // line lacks "\n" — the test pins that divergence instead of hiding it).
  const { execFileSync } = require("node:child_process");
  let python = null;
  try { execFileSync("python", ["-I", "-c", "print(1)"], { timeout: 5000 }); python = "python"; }
  catch { try { execFileSync("python3", ["-I", "-c", "print(1)"], { timeout: 5000 }); python = "python3"; } catch { /* unavailable — literals only */ } }
  // [label, content, readlines-count, wc-l-count]
  const CASES = [
    ["last line WITHOUT \\n", "a\nb", 2, 1],
    ["last line WITH \\n", "a\nb\n", 2, 2],
    ["empty file", "", 0, 0],
    ["single line, no trailing \\n", "a", 1, 0],
    ["CRLF", "a\r\nb\r\n", 2, 2],
    ["two empty lines at the end", "a\n\n\n", 3, 3],
  ];
  for (const [label, content, wantRl, wantWc] of CASES) {
    const fp = path.join(cwd, "conv_" + label.replace(/[^a-z]+/gi, "_") + ".py");
    fs.writeFileSync(fp, content, "utf8");
    // write tool reports the convention count
    const wres = await writeTool.run({ path: path.basename(fp), content }, ctx);
    assert(wres.output.includes(`(now ${wantRl} lines)`), `convention [${label}]: write result reports readlines count (${wantRl})`);
    // read metadata reports the same number
    const rres = await readTool.run({ path: path.basename(fp) }, ctx);
    assert(rres.output.includes(`[file: ${wantRl} lines total]`), `convention [${label}]: read metadata = ${wantRl}`);
    // wc -l equality/divergence pinned exactly (the no-trailing-\n divergence
    // only applies to non-empty files: an empty file is 0 for both)
    const wcSame = content.endsWith("\n") || wantRl === 0;
    assert(wantWc === (wcSame ? wantRl : wantRl - 1),
      `convention [${label}]: wc -l (${wantWc}) = ${wcSame ? "readlines" : "readlines - 1 (no trailing \\n — wc undercounts, documented)"}`);
    // LIVE cross-check against real python readlines (skipped when python absent)
    if (python) {
      const rl = Number(execFileSync(python, ["-I", "-c", "import sys;print(len(open(sys.argv[1], encoding='utf-8').readlines()))", fp],
        { encoding: "utf8", timeout: 10000 }).trim());
      assert(rl === wantRl, `convention [${label}]: real python readlines() = ${rl} (matches tool count ${wantRl})`);
    }
  }

  // (i) WRITE POLLUTION GUARD — read decorations pasted into content are rejected
  let polMsg = "";
  try {
    await writeTool.run(
      { path: "polluted_meta.py", content: "print(1)\nprint(2)\n\n[file: 5 lines total]" },
      ctx,
    );
  } catch (e) { polMsg = e.message; }
  assert(polMsg.includes("WRITE REJECTED") && polMsg.includes("metadata line"),
    "write pollution: metadata line in content rejected with targeted hint");
  assert(!fs.existsSync(path.join(cwd, "polluted_meta.py")), "write pollution: rejected write left NO file on disk");

  polMsg = "";
  try {
    await writeTool.run(
      { path: "polluted_num.py", content: "   1: first\n   2: second\n   3: third\n   4: fourth" },
      ctx,
    );
  } catch (e) { polMsg = e.message; }
  assert(polMsg.includes("WRITE REJECTED") && polMsg.includes("line-number prefixes"),
    "write pollution: ≥3 numbered lines rejected with targeted hint");
  assert(!fs.existsSync(path.join(cwd, "polluted_num.py")), "write pollution: numbered-paste write left NO file on disk");

  // NO false positive: 1-2 numbered lines or normal colon content pass through
  const okNum = await writeTool.run(
    { path: "few_numbers.py", content: "steps:\n  10: do one thing\n  20: do another" },
    ctx,
  );
  assert(okNum.output.includes("(now"), "write pollution: 2 numbered lines do NOT trip the guard (no false positive)");
  const okColon = await writeTool.run(
    { path: "plain_colon.py", content: "key: value\nother: 10: not at line start" },
    ctx,
  );
  assert(okColon.output.includes("(now"), "write pollution: ordinary colon content passes untouched");

  console.log(fail === 0 ? `\nLINE-NUM TESTS: ${pass} PASS / 0 FAIL` : `\nLINE-NUM TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
