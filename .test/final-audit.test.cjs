/* FINAL DEEP-DIVE AUDIT 2026-11-15 — regression tests for the approved P1+P2
 * fixes:
 *  - bashguard: newline segment bypass, set-variable indirection, PowerShell
 *    Copy-Item/Move-Item write verbs, pyrun list-form/dynamic subprocess.
 *  - telemetry: nested meta (tool-done outputPreview) secret redaction.
 *  - round-context: session-files render cap.
 *  - config: goalAnchorV2 ships ON.
 *  - engine: workflow run-lifecycle tools stripped from subagent reach.
 *  - prompts: shared rules block, no dead "# WORKSPACE MAP" reference,
 *    user-explicit carve-outs present.
 * Runs against dist/ like every other suite. */
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);
let pass = 0, fail = 0;
const check = (c, n) => { if (c) pass++; else fail++; assert(c, n); };

/* ── 1. bashguard (P1) ─────────────────────────────────────────────── */
const { classifyBashCommand, setVarIndirection } = require("../dist/tools/bashguard.js");
const WS = "C:\\Users\\Dev\\Desktop\\Can_project";
const v = (cmd, cwd = WS) => classifyBashCommand(cmd, cwd).verdict;

// newline = cmd.exe command terminator — a second LINE must be scanned
check(v('cd C:\\Users\\Public\\\necho x > pwn.txt') === "ask", "bashguard: newline cd-outside then write → ask");
check(v('cd C:\\Users\\Public\\\nrm -rf project-x') === "deny", "bashguard: newline cd-outside then recursive delete → deny (project-delete law, stronger than ask)");
check(v('echo one\necho two') === "allow", "bashguard: plain two-line command stays allow");
check(v('pytest -k test_shutdown\npython -m pytest -q') === "allow", "bashguard: benign two-line commands stay allow");

// set-variable indirection — %VAR% is not expandable by the classifier
check(v('set out=C:\\Users\\Public & echo x > %out%\\pwn.txt') === "ask", "bashguard: set-var indirection write → ask");
check(setVarIndirection("set out=C:\\X & type nul > %out%\\f") === "out", "setVarIndirection: returns the variable name");
check(setVarIndirection("set PROMPT=$p$g") === null, "setVarIndirection: assignment with NO reference → null");
check(setVarIndirection("echo %out%") === null, "setVarIndirection: reference with NO assignment → null");

// PowerShell *-Item write verbs were missing from WRITE_VERBS
check(v('Copy-Item .\\secret.txt C:\\Users\\Public\\') === "ask", "bashguard: Copy-Item outside workspace → ask");
check(v('Move-Item .\\data.txt C:\\Users\\Public\\data.txt') === "ask", "bashguard: Move-Item outside workspace → ask");
check(v('Copy-Item a.txt b.txt') === "allow", "bashguard: Copy-Item inside workspace stays allow");

// pyrun: subprocess list-form / dynamic first argument
check(v('python payload.py') === "allow", "pyrun: bare python call stays allow");
check(codeVerdict('import subprocess\nsubprocess.run(["rm", "-rf", "src"])') === "deny",
  "pyrun: subprocess LIST-FORM rm -rf inside workspace → deny (was silent allow)");
check(codeVerdict('import os\nos.system("cat .env")') === "deny", "pyrun: os.system literal .env read → deny");
check(codeVerdict('import subprocess\nsubprocess.run(cmd)') === "ask", "pyrun: subprocess with VARIABLE command → ask");
check(codeVerdict('import subprocess\nsubprocess.run(f"rm -rf {d}")') === "deny", "pyrun: subprocess with f-string recursive delete → deny (shell-tier source scan)");
check(codeVerdict('import subprocess\nsubprocess.run(["bash", "-c", script])') === "ask", "pyrun: argv list with a non-literal element → ask");
check(codeVerdict('import subprocess\nsubprocess.run(["python", "app.py"])') === "allow", "pyrun: benign literal argv list stays allow");
check(codeVerdict('import subprocess\nsubprocess.run(["shutil", "rm", "-rf", "src"])') === "deny", "pyrun: literal argv list with recursive delete → deny");

function codeVerdict(code) {
  const { classifyPythonCode } = require("../dist/tools/bashguard.js");
  return classifyPythonCode(code, WS).verdict;
}

/* ── 2. telemetry nested redaction (P2) ────────────────────────────── */
const { redactValue } = require("../dist/server/telemetry.js");
const nested = redactValue({ meta: { outputPreview: "key: sk-abcdef1234567890abcde done" } });
check(JSON.stringify(nested).includes("[REDACTED]"), "telemetry: nested meta.outputPreview secret → [REDACTED]");
check(redactValue("Bearer abcdef1234567890abcdef").includes("[REDACTED]"), "telemetry: top-level Bearer token → [REDACTED]");
check(redactValue(42) === 42 && redactValue(null) === null, "telemetry: non-string scalars pass through");

/* ── 3. session-files render cap (P2) ──────────────────────────────── */
const { renderSessionFiles } = require("../dist/agent/round-context.js");
const many = new Map(Array.from({ length: 20 }, (_, i) => [`f${i}.py`, i % 2 ? "edited" : "created"]));
const rendered = renderSessionFiles(many);
check(!rendered.includes("f0.py") && rendered.includes("+8 older"), "round-context: sessionFiles render caps at newest 12 with a +N note");
check(renderSessionFiles(new Map([["a.py", "created"]])) === "a.py (created)", "round-context: small sessionFiles render verbatim");

/* ── 4. goal anchor V2 ships ON (P2) ───────────────────────────────── */
const { DEFAULTS } = require("../dist/config.js");
check(DEFAULTS.goalAnchorV2 === true, "config: goalAnchorV2 default ON (legacy anchor was the documented drift bug)");

/* ── 5. workflow recursion shield (P1) ─────────────────────────────── */
const { WORKFLOW_LIFECYCLE_TOOLS } = require("../dist/workflow/engine.js");
const { TOOLS } = require("../dist/tools/index.js");
const wfToolNames = TOOLS.filter((t) => t.spec.name.endsWith("_workflow") || t.spec.name.includes("workflow")).map((t) => t.spec.name);
check(wfToolNames.length >= 10, "engine harness: workflow tools are registered in TOOLS");
check(wfToolNames.every((n) => WORKFLOW_LIFECYCLE_TOOLS.has(n)), "engine: EVERY workflow tool is in the subagent-stripped lifecycle set (no recursion path)");

/* ── 6. prompt hygiene (P2) ────────────────────────────────────────── */
const { systemPrompt, SHARED_HARD_RULES_TAIL } = require("../dist/agent/prompt.js");
const { gemmaSystemPrompt } = require("../dist/agent/gemma_prompt.js");
const { nativeSystemPrompt } = require("../dist/agent/native_prompt.js");
const sp = systemPrompt("C:\\proj", "2026-11-15");
const gp = gemmaSystemPrompt("C:\\proj", "2026-11-15");
const np = nativeSystemPrompt("C:\\proj", "2026-11-15");
check(!sp.includes("# WORKSPACE MAP") && !gp.includes("# WORKSPACE MAP") && !np.includes("# WORKSPACE MAP"),
  "prompts: no dead '# WORKSPACE MAP' reference in any system prompt");
check(sp.includes(SHARED_HARD_RULES_TAIL), "prompts: systemPrompt composes the SHARED rules tail (no verbatim duplicate block)");
check(sp.split("10. TEST INTEGRITY").length - 1 === 1, "prompts: rule 10 appears exactly ONCE in systemPrompt (drift risk closed)");
check(sp.includes("the ZERO-TEST MANDATE's new test file"), "prompts: scope rule carries the ZERO-TEST carve-out");
check(sp.includes("the user EXPLICITLY names") && gp.includes("the user EXPLICITLY names") && np.includes("the user EXPLICITLY names"),
  "prompts: user-explicit path carve-out present in all three prompts");
check(sp.includes("a delete the user EXPLICITLY requests") && gp.includes("a delete the user EXPLICITLY requests") && np.includes("a delete the user EXPLICITLY requests"),
  "prompts: user-explicit delete carve-out present in all three prompts");

console.log(`\nFINAL-AUDIT TESTS: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
