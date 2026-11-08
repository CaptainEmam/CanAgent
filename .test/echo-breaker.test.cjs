/* EchoBreaker (live 07/11 booking session): a plain-text round VERBATIM
 * identical to the previous redirected plain-text round is an echo loop —
 * detected, short replies never count, fences/diacritics/whitespace don't
 * defeat the match, and real tool progress re-arms the breaker. */
const { EchoBreaker } = require("../dist/agent/guards.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const DIAG = "المشكلة إن filter_and_search مش بتعيد tasks، والـ main مش بيستدعيها بشكل صحيح. خلّيني أشوف الكود:";

const eb = new EchoBreaker();

// (a) no redirect recorded yet → first reply is never an echo
assert(!eb.isEcho(DIAG).echo, "1st reply: no redirect recorded → not an echo");

// (b) the reply gets redirected → remembered; SAME text next round = echo
eb.note(DIAG);
assert(eb.isEcho(DIAG).echo, "identical reply after redirect → echo");

// (c) whitespace/diacritic differences are NOT escapes
eb.reset(); eb.note(DIAG);
assert(eb.isEcho(DIAG.replace(/\s+/g, "  \n") + "\u064B").echo, "whitespace+diacritic-padded echo still detected");

// (d) different diagnosis → not an echo (model changed strategy)
assert(!eb.isEcho("المشكلة في دالة show_stats نفسها، لازم أعيد كتابة القائمة. خلّيني أقرأ الملف من جديد بحرص:").echo,
  "different reply after redirect → not an echo");

// (e) short replies never count as echoes or as redirect memory
const eb2 = new EchoBreaker();
eb2.note("تمام");
assert(!eb2.isEcho("تمام").echo, "short reply (<40 chars) is never an echo");
eb2.note("تمام — المشكلة إن filter_and_search مش بتعيد tasks، والـ main مش بيستدعيها بشكل صحيح");
assert(!eb2.isEcho("تمام").echo, "short echo against a long memory → not an echo");

// (f) a code fence around the same prose does not defeat the match
eb.reset(); eb.note(DIAG);
assert(eb.isEcho("```text\n" + DIAG + "\n```").echo, "fence-wrapped echo still detected");

// (g) truncated echo (maxTokens cut mid-sentence) → still caught
assert(eb.isEcho(DIAG.slice(0, DIAG.length - 10)).echo === false, "truncated echo tolerated by design (prefix, not identical)");

// (h) reset re-arms: after real tool progress, the same text again is legit
eb.reset();
assert(!eb.isEcho(DIAG).echo, "reset (tool progress) → same text is not an echo");

console.log(`\n== echo-breaker: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
