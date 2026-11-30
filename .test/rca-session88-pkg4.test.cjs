/* Package 4 (Session 88 RCA 2026-11-30) — Shell HTML-entity normalization
 * (`&amp;&amp;` / `2&gt;&amp;1` outside quoted literals) & mutually-exclusive
 * OpenCV `pip install` conflict guard. */
"use strict";

const { unescapeShellEntities, detectConflictingPipInstall, TOOLS } = require("../dist/tools/index.js");
const { isNonFailureRefusal } = require("../dist/agent/evidence.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

(async () => {
  // 1) Exact Session 88 Round 8 leaked HTML entities unescaped cleanly
  const leaked = "cd C:\\Users\\Dev\\Desktop\\88 &amp;&amp; python -m pytest tests/test_qr_studio.py -v 2&gt;&amp;1";
  const fixed = unescapeShellEntities(leaked);
  assert(
    fixed === "cd C:\\Users\\Dev\\Desktop\\88 && python -m pytest tests/test_qr_studio.py -v 2>&1",
    `pkg4: unescapes leaked &amp;&amp; and 2&gt;&amp;1 (got: ${fixed})`,
  );

  // 2) Quoted literals containing HTML entities are NEVER mangled
  const quoted = 'python -c "print(\'a &amp; b &lt; c &gt; d\')" &amp;&amp; echo "&lt;div&gt;"';
  const fixedQuoted = unescapeShellEntities(quoted);
  assert(
    fixedQuoted === 'python -c "print(\'a &amp; b &lt; c &gt; d\')" && echo "&lt;div&gt;"',
    `pkg4: preserves HTML entities inside quoted strings while unescaping shell && (got: ${fixedQuoted})`,
  );

  // 3) Clean commands pass through untouched
  const clean = "python -m pytest -q && echo done";
  assert(unescapeShellEntities(clean) === clean, "pkg4: clean command passes through byte-identical");

  // 4) OpenCV conflict detection
  const hasOpenCv = (pkg) => pkg === "opencv-python";
  const errConflict = detectConflictingPipInstall("pip install opencv-contrib-python-headless 2>&1", hasOpenCv);
  assert(
    errConflict !== null && errConflict.includes("ERROR: REJECTED:") && errConflict.includes("opencv-python") && errConflict.includes("was NOT executed"),
    "pkg4: rejects opencv-contrib-python-headless when opencv-python is already installed",
  );
  assert(
    isNonFailureRefusal(errConflict) === true,
    "pkg4: OpenCV conflict rejection is classified as non-failure refusal (does not corrupt failStreak)",
  );

  // 5) Re-installing the SAME installed variant is allowed (idempotent `pip install -r requirements.txt` / retry)
  assert(
    detectConflictingPipInstall("pip install opencv-python>=4.8.0", hasOpenCv) === null,
    "pkg4: re-installing same opencv-python variant stays allowed",
  );

  // 6) Installing opencv-contrib-python-headless in a clean env (no other variant) is allowed
  assert(
    detectConflictingPipInstall("pip install opencv-contrib-python-headless", () => false) === null,
    "pkg4: installing opencv-contrib-python-headless in clean env stays allowed",
  );

  // 7) Explicit uninstall + install switch in same command is allowed
  assert(
    detectConflictingPipInstall("pip uninstall -y opencv-python && pip install opencv-contrib-python-headless", hasOpenCv) === null,
    "pkg4: explicit uninstall-then-install switch is allowed",
  );

  // 8) Installing two conflicting OpenCV variants in one command is rejected
  const errTwo = detectConflictingPipInstall("pip install opencv-python opencv-contrib-python", () => false);
  assert(errTwo !== null && errTwo.includes("ERROR: REJECTED:"), "pkg4: two conflicting OpenCV variants in one command rejected");

  // 9) Non-OpenCV pip installs untouched
  assert(detectConflictingPipInstall("pip install requests flask pytest", hasOpenCv) === null, "pkg4: normal pip install untouched");

  // 10) End-to-end bash tool execution with leaked `&amp;&amp;` actually runs cleanly!
  const bashTool = TOOLS.find((t) => t.spec.name === "bash");
  const res = await bashTool.run(
    { command: "echo pkg4_left &amp;&amp; echo pkg4_right" },
    { cwd: process.cwd(), approve: async () => true, status() {} },
  );
  assert(
    res.output.includes("pkg4_left") && res.output.includes("pkg4_right") && res.output.includes("exit code: 0 (success)"),
    `pkg4 e2e: bash executes unescaped &amp;&amp; cleanly (${res.output.replace(/\r?\n/g, " | ")})`,
  );

  console.log(`\nrca-session88-pkg4.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
