/* FINAL-AUDIT 4 (2026-11-15) — regression locks for the approved P1 fixes:
 *   1. bashguard verb-text normalization (reg.exe / "reg" / re^g deny bypasses)
 *   2. bare redirect (echo x>C:\outside — no whitespace before >)
 *   3. set-variable indirection escalates for ANY assign+reference pair
 *   4. redactSecrets: URL-embedded credentials + unquoted env-style lines
 *   5. sanitizeToolPairs: PARTIAL tool-result loss repaired (placeholder results)
 *   6. snapledger: "fatal" verdict marks the newest crashed batch
 *   7. native dup-skip answered (tested via the sanitizeToolPairs placeholder shape) */
const { classifyBashCommand, setVarIndirection } = require("../dist/tools/bashguard.js");
const { redactSecrets } = require("../dist/server/telemetry.js");
const { sanitizeToolPairs } = require("../dist/agent/round-context.js");
const { mergeEntry, markLastVerdict, findLastGreen } = require("../dist/snapledger.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const WS = "C:\\Users\\Dev\\Desktop\\Can_project";
const v = (cmd, cwd = WS) => classifyBashCommand(cmd, cwd).verdict;

/* ── 1. verb-text normalization: the raw-string bypass family ── */
assert(v("reg.exe add HKLM\\SOFTWARE\\Evil /v x /d 1") === "deny", "deny: reg.exe add HKLM (.exe unwrapped)");
assert(v('"reg" add HKLM\\SOFTWARE\\Evil /v x /d 1') === "deny", "deny: quoted verb (\"reg\" add HKLM)");
assert(v("re^g add HKLM\\SOFTWARE\\Evil /v x /d 1") === "deny", "deny: caret escape (re^g add HKLM)");
assert(v("sc.exe config wuauserv start= disabled") === "deny", "deny: sc.exe service reconfig");
assert(v('"sc" config wuauserv start= disabled') === "deny", "deny: quoted sc service reconfig");
assert(v("schtasks.exe /create /tn evil /tr evil.exe") === "deny", "deny: schtasks.exe persistence");
assert(v("wmic.exe process call create evil.exe") === "deny", "deny: wmic.exe process call");

/* benign spellings stay allowed (normalization must not over-deny) */
assert(v("npm test") === "allow", "allow: npm test (no verb tier)");
assert(v("git status") === "allow", "allow: git status");
assert(v("dir /b") === "allow", "allow: dir /b");
assert(v("pytest -q") === "allow", "allow: pytest -q");

/* ── 2. bare redirect: no whitespace before > ── */
assert(v("echo x>C:\\Users\\Public\\pwn.txt") === "ask", "ask: bare redirect writes OUTSIDE workspace");
assert(v("cd C:\\Users\\Public & echo x>pwn.txt") === "ask", "ask: bare redirect after cd-escape");
assert(v("whoami 2>C:\\Users\\Public\\err.txt") === "ask", "ask: stderr redirect (2>) outside workspace");
assert(v("python app.py > log.txt 2>&1") === "allow", "allow: in-workspace redirect + FD duplication (2>&1)");
assert(v("echo hello world") === "allow", "allow: no redirect at all");
assert(v('echo x > C:\\Users\\Dev\\Desktop\\Can_project\\out.txt') === "allow", "allow: in-workspace whitespace redirect");

/* ── 3. set-variable indirection — ANY assign+reference pair ── */
assert(v("set a=shutdown& %a% /s") === "ask", "ask: set var hides a deny-tier verb");
assert(v("set r=HKLM\\X& reg add %r%") === "ask", "ask: set var hides a registry target");
assert(v("set out=C:\\Users\\Public& echo x > %out%\\pwn.txt") === "ask", "ask: set var hides an outside write");
assert(v("set NAME=value") === "allow", "allow: set without a later %NAME% reference");
assert(setVarIndirection("set a=1 & echo %a%") === "a", "pure: setVarIndirection reports the variable name");
assert(setVarIndirection("set a=1 & echo done") === null, "pure: no reference → null");

/* ── 4. redactSecrets: the two closed gaps ── */
assert(redactSecrets("postgres://admin:s3cret@db.internal:5432/app") === "postgres://[REDACTED]@db.internal:5432/app",
  "redact: URL-embedded credentials");
assert(redactSecrets("SMTP_PASS=hunter2secret") === "SMTP_PASS=[REDACTED]",
  "redact: unquoted env-style secret line");
assert(redactSecrets("export API_TOKEN=abcdef123456") === "export API_TOKEN=[REDACTED]",
  "redact: export-prefixed env line");
assert(redactSecrets('{"api_key":"supersecret123"}').includes("[REDACTED]"),
  "redact: quoted JSON key-value (pre-existing rule intact)");
assert(redactSecrets("Bearer abcdefghijklmnop") === "Bearer [REDACTED]",
  "redact: Bearer header (pre-existing rule intact)");
assert(redactSecrets("PORT=8080\nMAX_RETRIES=3") === "PORT=8080\nMAX_RETRIES=3",
  "redact: benign env lines ride verbatim");

/* ── 5. sanitizeToolPairs: partial tool-result loss repaired ── */
const m = (id) => ({ role: "tool", tool_call_id: id, content: "ok " + id });
const a = (ids) => ({ role: "assistant", content: "", toolCalls: ids.map((id) => ({ id, name: "read", args: {} })) });

const full = sanitizeToolPairs([a(["c1", "c2"]), m("c1"), m("c2")]);
assert(full.length === 3 && full[1].tool_call_id === "c1" && full[2].tool_call_id === "c2",
  "pairs: complete pair set passes through unchanged");

const partial = sanitizeToolPairs([a(["c1", "c2"]), m("c1")]);
assert(partial.length === 3, "pairs: partial loss → placeholder appended");
assert(partial[2].role === "tool" && partial[2].tool_call_id === "c2" && /interrupted/.test(partial[2].content),
  "pairs: the unanswered call gets an explicit placeholder result");

const orphan = sanitizeToolPairs([{ role: "tool", tool_call_id: "x", content: "lost" }]);
assert(orphan.length === 0, "pairs: orphan tool result still dropped");

const severed = sanitizeToolPairs([a(["c1"]), { role: "assistant", content: "no calls here" }]);
assert(severed.length === 2 && severed[0].toolCalls === undefined,
  "pairs: assistant with ZERO results still severed (total-loss rule intact)");

const positional = sanitizeToolPairs([a(["c1", "c2", "c3"]), { role: "tool", content: "legacy result without id" }]);
assert(positional.length === 4, "pairs: legacy id-less results → positional repair");
assert(positional[2].tool_call_id === "c2" && positional[3].tool_call_id === "c3",
  "pairs: only the missing tail is synthesized (c2, c3)");

/* ── 6. snapledger: fatal verdict ── */
const ledger = mergeEntry(null, { n: 1, hash: "h1", subject: "s1", files: ["a.py"], verdict: null, ts: 1 });
const marked = markLastVerdict(ledger, "fatal");
assert(marked[0].verdict === "fatal", "snapledger: fatal verdict marks the newest batch");
assert(findLastGreen(marked) === null, "snapledger: a fatal batch is never a green bisection base");

console.log(fail === 0 ? "\nALL " + pass + " ASSERTIONS PASSED" : "\n" + fail + " FAILURES");
process.exit(fail ? 1 : 0);
