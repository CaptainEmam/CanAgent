/* A3 — UTF-8 hardening: buildBashEnv (PYTHONPATH order + UTF-8 mode) and
 * decodeUtf8 (multi-byte chars split across stream chunks stay intact —
 * the per-chunk `String(d)` decoding used to decay them into U+FFFD). */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { decodeUtf8, buildBashEnv } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-utf8-"));

(async () => {
  // (a) decodeUtf8 — Arabic char split mid-sequence across two chunks
  const arabic = "مرحبا بالعالم";
  const bytes = Buffer.from(arabic, "utf8");
  const splitAt = 3; // inside the 2-byte sequence of the second char
  const out1 = decodeUtf8([bytes.subarray(0, splitAt), bytes.subarray(splitAt)]);
  assert(out1 === arabic, "decodeUtf8: Arabic char split across chunks survives");

  // (b) emoji (4-byte) split across THREE chunks
  const emoji = "done ✅ ok";
  const eb = Buffer.from(emoji, "utf8");
  const out2 = decodeUtf8([eb.subarray(0, 6), eb.subarray(6, 8), eb.subarray(8)]);
  assert(out2 === emoji, "decodeUtf8: 4-byte emoji split across 3 chunks survives");

  // (c) many tiny chunks (worst case: byte-per-chunk) == single decode
  const bytewise = decodeUtf8(Array.from(bytes, (b) => Buffer.from([b])));
  assert(bytewise === arabic, "decodeUtf8: byte-per-chunk accumulation == single decode");

  // (d) buildBashEnv — PYTHONPATH: project root first, src/ second (when it exists), inherited last
  fs.mkdirSync(path.join(cwd, "src"));
  const env1 = buildBashEnv(cwd, { PYTHONPATH: "C:\\extra", PATH: "X" });
  const parts1 = String(env1.PYTHONPATH).split(path.delimiter);
  assert(parts1[0] === cwd, "buildBashEnv: project root is FIRST on PYTHONPATH");
  assert(parts1[1] === path.join(cwd, "src"), "buildBashEnv: src/ second when it exists");
  assert(parts1[2] === "C:\\extra", "buildBashEnv: inherited PYTHONPATH kept last");
  assert(env1.PATH === "X", "buildBashEnv: other base vars preserved");

  // (e) no src dir → no empty entry between root and inherited
  const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-utf8b-"));
  const env2 = buildBashEnv(cwd2, { PYTHONPATH: "C:\\extra" });
  const parts2 = String(env2.PYTHONPATH).split(path.delimiter);
  assert(parts2.length === 2 && parts2[0] === cwd2 && parts2[1] === "C:\\extra", "buildBashEnv: missing src/ leaves no gap");

  // (f) UTF-8 mode forced for python children
  assert(env1.PYTHONUTF8 === "1", "buildBashEnv: PYTHONUTF8=1 set");
  assert(env1.PYTHONIOENCODING === "utf-8", "buildBashEnv: PYTHONIOENCODING=utf-8 set");

  // (g) user-provided values are respected, never overridden
  const env3 = buildBashEnv(cwd, { PYTHONUTF8: "0", PYTHONIOENCODING: "cp1252" });
  assert(env3.PYTHONUTF8 === "0" && env3.PYTHONIOENCODING === "cp1252", "buildBashEnv: explicit user values win");

  // (h) empty inherited PYTHONPATH → no trailing separator
  const env4 = buildBashEnv(cwd, {});
  const parts4 = String(env4.PYTHONPATH).split(path.delimiter);
  assert(!parts4.some((p) => p === ""), "buildBashEnv: no empty segments from absent PYTHONPATH");

  console.log(`\nutf8: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
