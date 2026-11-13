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
  assert(/\(now 10 lines, was \d+\)/.test(w.output) || w.output.includes("(now 10 lines)"), "write: result reports `now N lines`");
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
  assert(polMsg.includes("WRITE REJECTED") && polMsg.includes("consecutive"),
    "write pollution: consecutive ascending read-style block rejected");

  // NO false positives: read's shape is number+colon+space with CONSECUTIVE
  // ascending numbers — spread or repeated numeric keys are legit content.
  const yamlSpread = await writeTool.run(
    { path: "yaml_spread.yml", content: "steps:\n  10: first\n  20: second\n  30: third\n" },
    ctx,
  );
  assert(yamlSpread.output.includes("(now"), "write pollution: YAML numeric keys 10/20/30 (non-consecutive) do NOT trip the guard");
  const jsonKeys = await writeTool.run(
    { path: "json_keys.json", content: "{\n  \"1\": \"a\",\n  \"2\": \"b\",\n  \"3\": \"c\"\n}\n" },
    ctx,
  );
  assert(jsonKeys.output.includes("(now"), "write pollution: JSON numeric-string keys do NOT trip the guard");
  const yamlRepeat = await writeTool.run(
    { path: "yaml_repeat.yml", content: "ports:\n  5: a\n  5: b\n  5: c\n" },
    ctx,
  );
  assert(yamlRepeat.output.includes("(now"), "write pollution: repeated (non-ascending) numeric keys do NOT trip the guard");
  const okNum = await writeTool.run(
    { path: "few_numbers.py", content: "steps:\n  10: do one thing\n  20: do another" },
    ctx,
  );
  assert(okNum.output.includes("(now"), "write pollution: 2 numbered lines do NOT trip the guard (no false positive)");

  // SAFETY OUTLET: identical content re-sent after the rejection is accepted
  // with a warning (and the outlet is one-shot — a third send re-locks).
  const outletContent = "   1: alpha\n   2: beta\n   3: gamma";
  polMsg = "";
  try { await writeTool.run({ path: "outlet.txt", content: outletContent }, ctx); }
  catch (e) { polMsg = e.message; }
  assert(polMsg.includes("WRITE REJECTED"), "outlet: first send of read-style block rejected");
  const outlet = await writeTool.run({ path: "outlet.txt", content: outletContent }, ctx);
  assert(fs.existsSync(path.join(cwd, "outlet.txt")), "outlet: identical re-send WRITES the file");
  assert(outlet.output.includes("WARNING") && outlet.output.includes("re-sent it IDENTICALLY"),
    "outlet: acceptance carries the explicit warning");
  polMsg = "";
  try { await writeTool.run({ path: "outlet2.txt", content: outletContent }, ctx); }
  catch (e) { polMsg = e.message; }
  assert(polMsg.includes("WRITE REJECTED"), "outlet: a DIFFERENT path with same content re-locks (one-shot outlet)");

  // (j) TRAILING-NEWLINE TOLERANCE at EOF — read's phantom entry is gone, so
  // a copied file tail may carry a "\n" the file does not have; edit must
  // still land instead of burning a "not found" round.
  await writeTool.run({ path: "tail_nonl.py", content: "first\nlast line" }, ctx); // no trailing \n
  const tailEd = await editTool.run(
    { path: "tail_nonl.py", oldString: "last line\n", newString: "last line edited\n" },
    ctx,
  );
  assert(!tailEd.output.includes("not found"), "tail: oldString ending \\n on a file WITHOUT trailing \\n still matches");
  assert(fs.readFileSync(path.join(cwd, "tail_nonl.py"), "utf8") === "first\nlast line edited\n",
    "tail: replacement applied; newString's \\n becomes the new file tail (verbatim)");
  assert(tailEd.output.includes("(now 2 lines)"), "tail: 'now N lines' follows the readlines convention");
  // regression pin: a file WITH a trailing \n and a \n-terminated oldString keeps working
  await writeTool.run({ path: "tail_nl.py", content: "first\nlast line\n" }, ctx);
  const tailNl = await editTool.run(
    { path: "tail_nl.py", oldString: "last line\n", newString: "last line edited\n" },
    ctx,
  );
  assert(fs.readFileSync(path.join(cwd, "tail_nl.py"), "utf8") === "first\nlast line edited\n",
    "tail: \\n-terminated file + \\n-terminated oldString unchanged behavior");

  // (k) INDENT SAFETY on indentation-sensitive formats
  // (a) YAML: constant delta corrected ON newString too → tree survives
  await writeTool.run({
    path: "tree.yml",
    content: "services:\n    web:\n        image: nginx\n        ports:\n            - \"8080\"\n",
  }, ctx);
  const yamlEd = await editTool.run({
    path: "tree.yml",
    oldString: "    image: nginx\n    ports:\n        - \"8080\"",
    newString: "  image: redis\n  ports:\n      - \"6379\"",
  }, ctx);
  assert(fs.readFileSync(path.join(cwd, "tree.yml"), "utf8") ===
    "services:\n    web:\n      image: redis\n      ports:\n          - \"6379\"\n",
    "indent a) YAML tree preserved: image/ports still under web (constant delta +4 applied to newString)");
  assert(yamlEd.output.includes("whitespace auto-corrected") && yamlEd.output.includes("Context around the edit"),
    "indent a) auto-corrected result carries 3-line context");

  // (b) Makefile: 4-space oldString vs tab recipes → tab swap on newString
  await writeTool.run({ path: "Makefile", content: "target:\n\techo hello\n\techo world\n" }, ctx);
  await editTool.run({
    path: "Makefile",
    oldString: "    echo hello\n    echo world",
    newString: "    echo HI\n    echo WORLD",
  }, ctx);
  assert(fs.readFileSync(path.join(cwd, "Makefile"), "utf8") === "target:\n\techo HI\n\techo WORLD\n",
    "indent b) Makefile recipes stay TABS (4-spaces ↔ tab swap applied to newString)");

  // (c) Python: constant delta (4 vs 0) corrects; non-constant (2/8 vs 4/8) rejects
  await writeTool.run({ path: "indent_c.py", content: "def f():\n    if x:\n        y()\n" }, ctx);
  await editTool.run({
    path: "indent_c.py",
    oldString: "if x:\n    y()",
    newString: "if x:\n    z()",
  }, ctx);
  assert(fs.readFileSync(path.join(cwd, "indent_c.py"), "utf8") === "def f():\n    if x:\n        z()\n",
    "indent c1) Python constant delta (missing 4) corrected on newString → structure kept");
  let indentMsg = "";
  try {
    await editTool.run({
      path: "indent_c.py",
      oldString: "  if x:\n    z()", // deltas 2 and 4 — NOT constant, NOT a literal substring
      newString: "  if x:\n    w()",
    }, ctx);
  } catch (e) { indentMsg = e.message; }
  assert(indentMsg.includes("oldString not found") && indentMsg.includes("Closest matching section"),
    "indent c2) non-constant delta REJECTED with closest-match diagnostics (no guessing)");
  assert(fs.readFileSync(path.join(cwd, "indent_c.py"), "utf8") === "def f():\n    if x:\n        z()\n",
    "indent c2) rejected edit left the file untouched");

  // brace language keeps the verbatim auto-apply (no transform required)
  await writeTool.run({ path: "brace.js", content: "function step() {\n    const x = 10;\n    return x;\n}\n" }, ctx);
  const braceEd = await editTool.run({
    path: "brace.js",
    oldString: "  const x = 10;\n  return x;",
    newString: "const x = 10;\nreturn x;",
  }, ctx);
  assert(braceEd.output.includes("whitespace auto-corrected"), "indent d) brace language auto-apply unchanged (verbatim)");

  // (l) EOL COHERENCE — the replacement lands in the file's dominant ending
  const bytes = (p) => fs.readFileSync(path.join(cwd, p), "utf8");
  // CRLF file, explicit \r\n oldString, \n newString → all CRLF (probe 4b bug)
  await writeTool.run({ path: "eol_crlf.txt", content: "alpha\r\nbeta\r\ngamma\r\n" }, ctx);
  await editTool.run({ path: "eol_crlf.txt", oldString: "beta\r\ngamma", newString: "X\nY\ngamma" }, ctx);
  assert(!/[^\r]\n/.test(bytes("eol_crlf.txt")), "eol a) CRLF file + explicit \\r\\n oldString + \\n newString → all CRLF");
  // LF file, newString carrying \r\n → normalized to LF
  await writeTool.run({ path: "eol_lf.txt", content: "alpha\nbeta\ngamma\n" }, ctx);
  await editTool.run({ path: "eol_lf.txt", oldString: "beta", newString: "B1\r\nB2" }, ctx);
  assert(!bytes("eol_lf.txt").includes("\r"), "eol b) LF file + \\r\\n newString → all LF");
  // MIXED file → newString verbatim, untouched lines keep their own endings
  await writeTool.run({ path: "eol_mixed.txt", content: "a\r\nb\nc\r\n" }, ctx);
  await editTool.run({ path: "eol_mixed.txt", oldString: "b", newString: "X\nY" }, ctx);
  assert(bytes("eol_mixed.txt") === "a\r\nX\nY\nc\r\n",
    "eol c) mixed file: untouched lines byte-exact, newString inserted verbatim");

  // (m) SYNTAX CHECKS — py_compile fallback (no-ruff path) + JSON.parse
  // JSON: broken config named the same round it is saved
  await writeTool.run({ path: "cfg.json", content: "{\n  \"a\": 1\n}\n" }, ctx);
  const jsonOk = await editTool.run({ path: "cfg.json", oldString: "\"a\": 1", newString: "\"a\": 2" }, ctx);
  assert(!jsonOk.output.includes("INVALID"), "syntax: valid JSON edit carries NO note");
  const jsonBad = await editTool.run({ path: "cfg.json", oldString: "\"a\": 2", newString: "\"a\": 2,," }, ctx);
  assert(jsonBad.output.includes("JSON is INVALID"), "syntax: broken JSON named immediately by the edit result");
  // Python (ruff absent here → py_compile fallback): broken parse named file+line
  await writeTool.run({ path: "syn.py", content: "x = 1\n" }, ctx);
  const pyBad = await editTool.run({ path: "syn.py", oldString: "x = 1", newString: "x = (" }, ctx);
  assert(/py-compile FAILED \(line \d+: (SyntaxError|IndentationError|ValueError)/.test(pyBad.output),
    "syntax: broken python named via py_compile fallback (line + error)");
  const pyOk = await editTool.run({ path: "syn.py", oldString: "x = (", newString: "x = 2" }, ctx);
  assert(!pyOk.output.includes("unavailable"), "syntax: python available → checked clean → NO 'unavailable' note");
  // YAML is not a syntax-checkable extension → auto-corrected edit notes the gap honestly
  const ymlEd = await editTool.run({
    path: "tree.yml",
    oldString: "  image: redis\n  ports:\n      - \"6379\"", // file has 6/6/10 — constant delta +4
    newString: "  image: nginx\n  ports:\n      - \"8080\"",
  }, ctx);
  assert(ymlEd.output.includes("whitespace auto-corrected") && ymlEd.output.includes("syntax check unavailable"),
    "syntax: non-checkable ext after auto-correction says 'syntax check unavailable'");

  // (n) FileShare.None lock (live PowerShell probe, Windows only) — honest
  // SAVE FAILED message, zero .cantmp leftovers, clean retry after release.
  if (process.platform === "win32") {
    const { execFile: xexec } = require("node:child_process");
    await writeTool.run({ path: "locked.txt", content: "lock test\nline two\n" }, ctx);
    const lockPath = path.join(cwd, "locked.txt");
    const psCmd = "$fs=[System.IO.File]::Open('" + lockPath.replace(/\\/g, "/") + "','Open','Read','None'); Start-Sleep -Seconds 25; $fs.Close()";
    xexec("powershell", ["-NoProfile", "-Command", psCmd], { timeout: 40000 }, () => {});
    // wait until the lock is REALLY held (a node exclusive open fails EBUSY)
    let locked = false;
    for (let i = 0; i < 50 && !locked; i++) {
      try { const fd = fs.openSync(lockPath, "r+"); fs.closeSync(fd); await new Promise((r) => setTimeout(r, 300)); }
      catch { locked = true; }
    }
    assert(locked, "lock: PowerShell FileShare.None lock established");
    let lockMsg = "";
    try { await editTool.run({ path: "locked.txt", oldString: "line two", newString: "line EDITED" }, ctx); }
    catch (e) { lockMsg = e.message; }
    assert(lockMsg.includes("EDIT FAILED") && lockMsg.includes("locked by another process"),
      "lock: FileShare.None produces a clear locked-file message (not misleading 'File not found')");
    assert(!fs.readdirSync(cwd).some((f) => f.includes("cantmp")), "lock: NO .cantmp leftover after the failed save");
    // (content-intactness is proven by the successful retry below — the file
    // is unreadable WHILE the FileShare.None lock is held)
    // wait for release (exclusive open succeeds again)
    for (let i = 0; i < 60; i++) {
      try { const fd = fs.openSync(lockPath, "r+"); fs.closeSync(fd); break; }
      catch { await new Promise((r) => setTimeout(r, 500)); }
    }
    const retry = await editTool.run({ path: "locked.txt", oldString: "line two", newString: "line EDITED" }, ctx);
    assert(retry.output.includes("Edited locked.txt"), "lock: retry after release succeeds");
  }

  // (o) REMOVED-LINES REPORT — overwrites report what vanished, computed in
  // code (bench-0 finding: two runs "completed" the 20-line task while
  // dropping one of the original 10 lines and nothing said so).
  {
    const ten = Array.from({ length: 10 }, (_, i) => `orig line ${i + 1}`).join("\n");
    // NEW file → no removal report at all
    const wNew = await writeTool.run({ path: "rem-report.md", content: ten }, ctx);
    assert(!wNew.output.includes("vs previous"), "removed-report: a NEW file carries no removal report");
    // overwrite dropping exactly ONE original line → named with its old line number
    const nine = ten.split("\n").filter((_, i) => i !== 2).join("\n");
    const wDrop = await writeTool.run({ path: "rem-report.md", content: nine }, ctx);
    assert(wDrop.output.includes("was 10 — vs previous: +0 −1"), "removed-report: dropped line → was 10, +0 −1 (got: " + wDrop.output.split("\n")[0] + ")");
    assert(wDrop.output.includes("REMOVED original lines (1)") && wDrop.output.includes("[L3] orig line 3"),
      "removed-report: the REMOVED line is named with its old-file line number");
    assert(wDrop.output.includes("restore them with edit"), "removed-report: the restore guidance is present");
    // identical rewrite → the existing no-change path, untouched
    const wSame = await writeTool.run({ path: "rem-report.md", content: nine }, ctx);
    assert(wSame.output.includes("no change"), "removed-report: identical rewrite stays a no-change");
    // completely different 30-line content → bounded summary, never a flood
    const flood = Array.from({ length: 30 }, (_, i) => `brand new ${i + 1}`).join("\n");
    const wFlood = await writeTool.run({ path: "rem-report.md", content: flood }, ctx);
    assert(/REMOVED original lines \(9\)/.test(wFlood.output) && wFlood.output.includes("+4 more"),
      "removed-report: 9 removals → 5 named samples + '+4 more' (bounded)");
    assert(wFlood.output.split("\n").length < 40, "removed-report: the report stays bounded even for a total rewrite");
    // meta carries the evidence-card data (+N −M for telemetry/UI)
    const metaAny = wFlood.meta || {};
    assert(metaAny.removedLines === 9 && metaAny.addedLines === 30 && metaAny.wasLines === 9,
      "removed-report: meta exposes removedLines/addedLines/wasLines for telemetry + the evidence card");
  }

  console.log(fail === 0 ? `\nLINE-NUM TESTS: ${pass} PASS / 0 FAIL` : `\nLINE-NUM TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
