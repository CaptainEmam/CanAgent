/* A4 — availability-aware Windows lint: binaries that DO exist on PATH
 * (Git for Windows' ls/grep/head…) must not be false-rejected, while
 * syntax-level POSIX constructs stay unconditional. Cold cache = old
 * reject (backward compatible with every existing test). */
const { lintWindowsCommandWith, lintWindowsCommand, unixToolCache, warmUnixToolProbe } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const YES = () => true;
const NO = () => false;

(async () => {
  // (a) cold cache → the old safe behavior (backward compatibility)
  unixToolCache.clear();
  assert(lintWindowsCommand("ls -R") !== null, "cold cache: ls rejected (old behavior)");
  assert(lintWindowsCommand("dir && echo ok") === null, "cold cache: plain cmd command passes");

  // (b) A4 core fix — available binary is NOT rejected
  assert(lintWindowsCommandWith(NO, "ls -R") !== null, "ls unavailable → rejected");
  assert(lintWindowsCommandWith(YES, "ls -R") === null, "ls on PATH → ALLOWED (the false-rejection fix)");
  assert(lintWindowsCommandWith(YES, "cat a.txt | grep foo") === null, "cat|grep on PATH → allowed");
  assert(lintWindowsCommandWith(NO, "cat a.txt | grep foo") !== null, "cat|grep absent → rejected");

  // (c) pipe-into-binary rules consult availability
  assert(lintWindowsCommandWith(YES, "type x | grep err") === null, "grep on PATH → pipe allowed");
  assert(lintWindowsCommandWith(NO, "type x | grep err") !== null, "grep absent → pipe rejected");
  assert(lintWindowsCommandWith(YES, "run | tee out.txt") === null, "tee on PATH → allowed");
  assert(lintWindowsCommandWith(NO, "run | tee out.txt") !== null, "tee absent → rejected");
  assert(lintWindowsCommandWith(YES, "xargs doit") === null, "xargs on PATH → allowed");

  // (d) head/tail -N: rejected only when NEITHER exists
  assert(lintWindowsCommandWith(NO, "type big.txt | head -5") !== null, "head+tail absent → rejected");
  assert(lintWindowsCommandWith((n) => n === "head", "type big.txt | head -5") === null, "head exists (tail missing) → allowed");
  assert(lintWindowsCommandWith((n) => n === "tail", "type big.txt | tail -5") === null, "tail exists (head missing) → allowed");

  // (e) syntax checks are UNCONDITIONAL even when every binary exists
  assert(lintWindowsCommandWith(YES, "echo $(ls)") !== null, "$() rejected even with ls present");
  assert(lintWindowsCommandWith(YES, "echo ${VAR}") !== null, "${} rejected unconditionally");
  assert(lintWindowsCommandWith(YES, "echo `cmd`") !== null, "backticks rejected unconditionally");
  assert(lintWindowsCommandWith(YES, "python -c 'print(1)'") !== null, "single quotes rejected unconditionally");

  // (f) quoted regions never trip the lint (regression)
  assert(lintWindowsCommandWith(NO, 'echo "it\'s fine"') === null, "single quote INSIDE double quotes passes");
  assert(lintWindowsCommandWith(YES, 'echo "a && b" && echo done') === null, "&& inside quotes passes");

  // (g) the warm probe populates every known name (real machine, values machine-dependent)
  await warmUnixToolProbe();
  await warmUnixToolProbe(); // idempotent second call
  const names = ["ls", "cat", "rm", "mv", "cp", "touch", "which", "uname", "grep", "head", "tail", "tee", "xargs"];
  assert(names.every((n) => typeof unixToolCache.get(n) === "boolean"), "warm probe: all 13 names cached as booleans");
  const truths = names.filter((n) => unixToolCache.get(n)).length;
  console.log(`      (this machine: ${truths}/${names.length} unix tools on PATH)`);

  console.log(`\nlint: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
