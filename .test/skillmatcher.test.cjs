/* DEEP AUDIT §6 — skill auto-injection matcher (mechanical, model-independent).
 * Threshold >= 2 distinctive trigger words is DELIBERATE: single-word firing
 * would auto-load skills on every mention (false-positive storm). */
const { SkillRegistry } = require("../dist/plugins/skills.js");
const path = require("node:path");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const r = new SkillRegistry(path.join(ROOT, "skills"), [], null);
r.refresh(path.join(ROOT, "skills"), [], null);

assert(r.matchForTask("Fix the pytest failures: 3 tests failing with traceback errors, run the suite")?.name === "debugging", "matcher: failure/traceback task → debugging");
assert(r.matchForTask("Build a new FastAPI backend with SQLAlchemy async endpoints")?.name === "fastapi-build", "matcher: FastAPI task → fastapi-build");
assert(r.matchForTask("restructure the modules and improve code structure")?.name === "refactor", "matcher: restructure task → refactor");
assert(r.matchForTask("commit my work and make a version tag")?.name === "git-workflow", "matcher: commit task → git-workflow");
assert(r.matchForTask("hello, what is your name?") === null, "matcher: chat task → no skill");
assert(r.matchForTask("write the tests for the auth module") === null, "matcher: weak single-keyword task stays below the deliberate >=2 threshold");
assert(r.matchForTask("") === null, "matcher: empty task → no skill");

console.log(`
SKILL-MATCHER TESTS: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
