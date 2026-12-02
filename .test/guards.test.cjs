/* A1 — Pipeline guards: CommandLoopGuard transitions (extracted VERBATIM
 * from run()) + firstErrorExcerpt + the HANG-WATCH guard + honest kill-cause
 * formatting. Same verdicts as the live-proven inline logic: inject at 2
 * identical failures, block at 4, success/code-touch resets, cmd-or-signature
 * change restarts the streak. Hang: 1st timeout → 30s fast-fail, 2nd →
 * diagnosis inject, 3rd → environment-stalled; any non-timeout resets. */
const {
  CommandLoopGuard, HangGuard, RoundFailureGuard, ChurnBreaker, DupStreakGuard,
  MalformedGuard, RefusalChallengeGuard, AdvisoryGuard, STRUCTURAL_EDIT_FEEDBACK,
  HANG_FAST_FAIL_MS, REPEAT_FEEDBACK, PERSISTENT_FAILURE_FEEDBACK, firstErrorExcerpt,
  extractErrorFingerprint,
} = require("../dist/agent/guards.js");
const { formatKillExit } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const FAIL_OUT = "stdout:\nTraceback (most recent call last):\n  File \"app.py\", line 9\nValueError: bad\nexit code: 1 (FAILED)";
const FAIL_OUT2 = "stderr:\nboom\nexit code: 1 (FAILED)";
const OK_OUT = "stdout:\nhello\nexit code: 0 (success)";

(async () => {
  const g = new CommandLoopGuard();

  // (a) first failure — silent observation, streak 1
  let v = g.observe("python diag.py", FAIL_OUT);
  assert(!v.block && !v.inject && !v.warn && g.count === 1, "1st failure: silent, streak=1");

  // (b) second IDENTICAL failure — real-error feedback injected
  v = g.observe("python diag.py", FAIL_OUT);
  assert(!v.block && g.count === 2, "2nd identical failure: streak=2, no block");
  assert(v.inject && v.inject.includes("[command loop detected]") && v.inject.includes("ValueError: bad"), "2nd failure: inject carries the REAL error excerpt");
  assert(v.inject && v.inject.startsWith("[system harness notice: automated guard"), "2nd failure: inject framed as a harness notice");
  assert(v.warn && v.warn.includes("×2"), "2nd failure: ui warn present");
  assert(!v.inject.includes("exit code: 0"), "2nd failure: inject never claims success");

  // (c) third identical — feedback repeats, still no block
  v = g.observe("python diag.py", FAIL_OUT);
  assert(!v.block && g.count === 3 && v.inject !== null, "3rd identical: inject again, no block");

  // (d) fourth identical — BLOCK
  v = g.observe("python diag.py", FAIL_OUT);
  assert(v.block === true && v.warn && v.warn.includes("4×"), "4th identical: BLOCK + honest warn");
  assert(!v.inject, "4th identical: no inject on block");

  // (e) success resets the streak
  v = g.observe("python diag.py", OK_OUT);
  assert(!v.block && !v.inject && g.count === 0, "success: resets to 0");
  v = g.observe("python diag.py", FAIL_OUT);
  assert(g.count === 1, "post-success failure restarts at 1");

  // (f) DIFFERENT command (same signature) restarts the streak
  const g2 = new CommandLoopGuard();
  g2.observe("python a.py", FAIL_OUT2);
  g2.observe("python a.py", FAIL_OUT2);
  assert(g2.count === 2, "setup: streak 2");
  v = g2.observe("python b.py", FAIL_OUT2);
  assert(g2.count === 1 && !v.inject, "different command, same sig: streak restarts at 1");

  // (g) SAME command, DIFFERENT error signature restarts the streak.
  // Signature contract (original live-proven logic): the EXIT CODE wins when
  // present — so a new signature needs a different exit code (or an ERROR:
  // line when no exit-code line exists).
  g2.reset();
  g2.observe("python a.py", FAIL_OUT2); // exit code: 1
  g2.observe("python a.py", FAIL_OUT2); // exit code: 1 → streak 2
  assert(g2.count === 2, "setup2: streak 2");
  v = g2.observe("python a.py", "stderr:\nSyntaxError now\nexit code: 3 (FAILED)");
  assert(g2.count === 1 && !v.inject, "same command, new exit code: streak restarts");

  // (h) reset() from a code-touching round
  g2.reset();
  assert(g2.count === 0 && g2.lastCommand === "", "reset(): streak and lastCommand cleared");

  // (i) exit-code signature match (no traceback text at all)
  const g3 = new CommandLoopGuard();
  g3.observe("x", "exit code: 2 (FAILED)");
  v = g3.observe("x", "exit code: 2 (FAILED)");
  assert(g3.count === 2 && v.inject !== null, "same exit-code signature accumulates");

  // (j) firstErrorExcerpt — anchored at the error, capped
  const ex = firstErrorExcerpt(FAIL_OUT);
  assert(ex.startsWith("Traceback"), "excerpt: anchored at the Traceback line");
  assert(ex.includes("ValueError"), "excerpt: carries the exception");
  assert(firstErrorExcerpt("plain output").startsWith("plain output"), "excerpt: no error marker → starts at line 0");
  assert(firstErrorExcerpt("") === "(no output captured)", "excerpt: empty → honest placeholder");
  assert(firstErrorExcerpt("x\n".repeat(500)).length <= 700, "excerpt: capped at 700 chars");

  // (k) HANG-WATCH — escalation ladder (live 01/11 RCA)
  const h = new HangGuard();
  assert(!h.suspected && h.count === 0, "hang: fresh guard is calm");
  let hv = h.observe("stdout:\nnothing\nexit code: ? (killed: TOOL TIMEOUT — the command hung 60s with no exit)");
  assert(hv.slowTimeoutMs === HANG_FAST_FAIL_MS && hv.slowTimeoutMs === 30000 && !hv.stall && !hv.inject, "hang #1: fast-fail cap engaged, no inject");
  assert(hv.warn && hv.warn.includes("30s"), "hang #1: ui warn announces the fast-fail budget");
  assert(h.suspected, "hang #1: suspected=true");
  hv = h.observe("exit code: ? (killed: TOOL TIMEOUT — the command hung 30s with no exit)");
  assert(hv.inject && hv.inject.includes("[command hang]") && hv.inject.includes("messagebox"), "hang #2: diagnosis injected (guides checking blocking GUI/input/loops + shell)");
  assert(!hv.stall, "hang #2: no stall yet");
  hv = h.observe("exit code: ? (killed: TOOL TIMEOUT — the command hung 30s with no exit)");
  assert(hv.stall === true, "hang #3: STALL — turn ends honestly");

  // (l) HANG-WATCH — any non-timeout outcome resets (recovery detection)
  const h2 = new HangGuard();
  h2.observe("exit code: ? (killed: TOOL TIMEOUT — the command hung 60s with no exit)");
  assert(h2.suspected, "setup: suspected after one hang");
  hv = h2.observe("stdout:\nhello\nexit code: 0 (success)");
  assert(!h2.suspected && hv.slowTimeoutMs === null, "success: hang cleared, fast-fail cap lifted");
  h2.observe("exit code: ? (killed: TOOL TIMEOUT — hung)");
  hv = h2.observe("stdout:\nx\nexit code: 1 (FAILED)"); // normal failure ≠ hang
  assert(!h2.suspected && !hv.stall, "normal failure: resets the hang streak");
  hv = h2.observe("exit code: ? (killed: USER STOP)");
  assert(!h2.suspected && !hv.stall, "user stop: resets (never misread as an environment hang)");

  // (m) honest kill-cause formatting (formatKillExit)
  assert(formatKillExit(0, null, 1000, 120000, false) === "exit code: 0 (success)", "kill: success line EXACT (guards parse it)");
  assert(formatKillExit(1, null, 5000, 120000, false) === "exit code: 1 (FAILED)", "kill: normal failure line EXACT");
  assert(formatKillExit(null, "SIGTERM", 120_100, 120_000, false) === "exit code: ? (killed: TOOL TIMEOUT — the command hung 120s with no exit)", "kill: our timeout named honestly");
  assert(formatKillExit(null, "SIGTERM", 20_000, 120_000, false) === "exit code: ? (killed by external signal SIGTERM — user stop, antivirus or system)", "kill: external signal named honestly");
  assert(formatKillExit(null, "SIGTERM", 3000, 120_000, true) === "exit code: ? (killed: USER STOP)", "kill: user stop takes precedence");
  assert(/\?/.test(formatKillExit(null, null, 10, 1000, false)), "kill: null code+signal still reports ?");

  // (n) RoundFailureGuard — REPEAT ladder. Original semantics: repeatFails
  // counts repeats BEYOND the first round → inject at the 3rd identical
  // round (2 repeats), stop at the 5th (4 repeats).
  const rf = new RoundFailureGuard();
  const SIG = 'bash\u0000{"command":"python diag.py"}';
  let rv = rf.observe(SIG, true);
  assert(!rv.stop && rv.events.length === 0, "roundfail: 1st identical failure silent");
  rv = rf.observe(SIG, true);
  assert(!rv.stop && rv.events.length === 0, "roundfail: 2nd identical round silent (1 repeat)");
  rv = rf.observe(SIG, true);
  assert(!rv.stop && rv.events.some((e) => e.type === "inject" && e.text === REPEAT_FEEDBACK), "roundfail: 3rd identical (2 repeats) → REPEAT_FEEDBACK injected");
  assert(rv.events.findIndex((e) => e.type === "inject") < rv.events.findIndex((e) => e.type === "warn"), "roundfail: inject emitted BEFORE warn (original order)");
  rv = rf.observe(SIG, true);
  assert(!rv.stop, "roundfail: 4th identical — still no stop (3 repeats)");
  rv = rf.observe(SIG, true);
  assert(rv.stop && rv.events.some((e) => e.type === "warn" && e.text.includes("4×")), "roundfail: 5th identical (4 repeats) → STOP");

  // (o) RoundFailureGuard — signature change resets the repeat counter
  const rf2 = new RoundFailureGuard();
  rf2.observe("sigA", true);
  rf2.observe("sigA", true);
  rv = rf2.observe("sigB", true); // args changed → different signature
  assert(!rv.stop && !rv.events.length, "roundfail: different signature restarts (args changed → identical-call guards stay silent)");
  assert(!rf2.observe("sigB", true).events.some((e) => e.text === REPEAT_FEEDBACK), "roundfail: new sig 2nd failure does not trigger REPEAT_FEEDBACK");

  // (p) RoundFailureGuard — PERSISTENT ladder (all-failing rounds, changing args)
  // Package 22-B ceilings: diagnostic feedback at 4, same-error stop at 6.
  const rf3 = new RoundFailureGuard();
  for (let i = 0; i < 3; i++) rf3.observe("sig" + i, true);
  rv = rf3.observe("sig3", true); // 4th consecutive all-failing round
  assert(!rv.stop && rv.events.some((e) => e.type === "inject" && e.text === PERSISTENT_FAILURE_FEEDBACK), "roundfail: 4th all-failing → PERSISTENT feedback");
  rv = rf3.observe("sig4", true); // 5th — sent ONCE
  assert(!rv.events.some((e) => e.text === PERSISTENT_FAILURE_FEEDBACK), "roundfail: persistent feedback sent exactly once");
  rv = rf3.observe("sig5", true); // 6th — STOP
  assert(rv.stop && rv.events.some((e) => e.text.includes("6 consecutive")), "roundfail: 6th all-failing → STOP");

  // (q) RoundFailureGuard — VERIFIED success resets BOTH counters and re-arms persistent
  rv = rf3.observe("sigX", false, true);
  assert(!rv.stop && !rv.events.length, "roundfail: verified round silent");
  rv = rf3.observe("sigY", true);
  assert(!rv.events.some((e) => e.text === PERSISTENT_FAILURE_FEEDBACK), "roundfail: persistent re-armed after success (needs 4 fresh failures)");
  assert(rf3.observe("sigY", true).events.length === 0, "roundfail: repeat counter restarted at 1");

  // (q2) RoundFailureGuard — MIXED round (edit "succeeds" + red pytest) HOLDS
  // the streak instead of resetting it (session 06/11: the red-test loop
  // never reached the threshold because every round reset it).
  const rf4 = new RoundFailureGuard();
  for (let i = 0; i < 3; i++) rf4.observe("failSig" + i, true); // 3 failing rounds
  rv = rf4.observe("mixedSig", false); // mixed: edit ok + bash failed, NOT verified
  assert(!rv.stop && !rv.events.length, "roundfail: mixed round silent (held)");
  rv = rf4.observe("failSigX", true);
  assert(rv.events.some((e) => e.type === "inject" && e.text === PERSISTENT_FAILURE_FEEDBACK),
    "roundfail: mixed round did NOT reset the streak (3 failures + hold + 1 = 4 → PERSISTENT fires)");
  // unverified successful bash (a diagnostic) also only HOLDS, never resets
  rf4.reset();
  rf4.observe("f0", true);
  rf4.observe("f1", true);
  rv = rf4.observe("diagSig", false); // successful non-verification bash
  assert(!rv.events.length, "roundfail: passing diagnostic holds silently");
  assert(rf4.observe("f2", true).events.length === 0, "roundfail: streak held at 3 after diagnostic (not reset)");

  // (q3) RoundFailureGuard — PROGRESSIVE FAILURES (Package 12-A + Package 22-B):
  // When consecutive failures carry DISTINCT `file:line + Exception Type`
  // fingerprints (real multi-file refactor progress), survive past the 6-round
  // same-error stop up to the 10-round progressive ceiling. Same fingerprint
  // repeating still stops strictly at 6.
  {
    assert(typeof extractErrorFingerprint === "function", "progressive: extractErrorFingerprint is exported");
    if (typeof extractErrorFingerprint === "function") {
      const fp1 = extractErrorFingerprint([
        "stdout:\napp\\api\\auth.py:5: in <module>\nE   ImportError: cannot import name 'authenticate_user'\nexit code: 1 (FAILED)",
      ]);
      const fp2 = extractErrorFingerprint([
        "stdout:\napp\\api\\auth.py:5: in <module>\nE   NameError: name 'x' is not defined\nexit code: 1 (FAILED)",
      ]);
      const fp3 = extractErrorFingerprint([
        "stdout:\n  File \"C:\\ws\\app\\api\\projects.py\", line 14, in <module>\nTypeError: bad dep\nexit code: 1 (FAILED)",
      ]);
      assert(fp1.includes("auth.py:5") && fp1.includes("ImportError"), `progressive: fingerprint combines file:line + Exception (got: ${fp1})`);
      assert(fp1 !== fp2, `progressive: same file:line with different Exception produces distinct fingerprint (${fp1} vs ${fp2})`);
      assert(fp3.includes("projects.py:14") && fp3.includes("TypeError"), `progressive: parses standard Python Traceback File/line + Exception (got: ${fp3})`);
    }

    const rfProg = new RoundFailureGuard();
    const steps = Array.from({ length: 10 }, (_, i) => `app/api/mod_${i}.py:${10 + i}|${i % 2 === 0 ? "ImportError" : "AssertionError"}`);
    let stoppedBefore10 = false;
    let rv6 = null;
    let rv9 = null;
    let rv10 = null;
    for (let i = 0; i < 10; i++) {
      const v = rfProg.observe("progSig_" + i, true, false, steps[i]);
      if (i === 5) rv6 = v;
      if (i === 8) rv9 = v;
      if (i === 9) rv10 = v;
      if (i < 9 && v.stop) stoppedBefore10 = true;
    }
    assert(rv6 && !rv6.stop, "progressive: 6th round with distinct file:line+Exception does NOT stop");
    assert(!stoppedBefore10 && rv9 && !rv9.stop, "progressive: distinct progressive failures survive through round 9");
    assert(rv10 && rv10.stop === true, "progressive: stops cleanly at the 10-round progressive ceiling");

    const rfStuck = new RoundFailureGuard();
    let rvStuck6 = null;
    for (let i = 0; i < 6; i++) {
      rvStuck6 = rfStuck.observe("stuckSig_" + i, true, false, "app/api/tasks.py:57|ImportError");
    }
    assert(rvStuck6 && rvStuck6.stop === true, "progressive: SAME file:line+Exception repeating still stops strictly at 6");
  }

  // (r) ChurnBreaker — 3 same-file failures → pause once; 6 → redirect
  const cb = new ChurnBreaker();
  let cv = cb.observe(false, ["app.py"], true);
  assert(!cv.pauseNoteFile && cb.count === 1, "churn: 1st failed edit round silent");
  cb.observe(false, ["app.py"], true);
  cv = cb.observe(false, ["app.py"], true);
  assert(cv.pauseNoteFile === "app.py" && !cv.redirectFile, "churn: 3rd same-file failure → CHURN_PAUSE");
  cv = cb.observe(false, ["app.py"], true);
  assert(cv.pauseNoteFile === null, "churn: pause NOT repeated for the same file");
  cb.observe(false, ["app.py"], true); // 5th
  cv = cb.observe(false, ["app.py"], true); // 6th → redirect
  assert(cv.redirectFile === "app.py" && cb.count === 0, "churn: 6th same-file failure → redirect + streak reset");

  // (s) ChurnBreaker — different file restarts; success resets; clean rounds ignored
  const cb2 = new ChurnBreaker();
  cb2.observe(false, ["a.py"], true);
  cv = cb2.observe(false, ["b.py"], true);
  assert(cb2.count === 1 && cb2.target === "b.py", "churn: switching files restarts the streak");
  cv = cb2.observe(false, ["c.py", "d.py"], true); // mixed targets → no single target
  assert(cb2.count === 1 && cb2.target === "", "churn: mixed-file round counts but never accumulates a target");
  cb2.observe(true, [], true); // bash passed → reset
  assert(cb2.count === 0 && cb2.target === "", "churn: passing bash resets");
  cb2.observe(false, ["a.py"], false); // touched but clean round
  assert(cb2.count === 0, "churn: clean authoring round (no failure) does NOT count (gemma 3-chunk authoring safe)");

  // (r2) ChurnBreaker — CROSS-FILE churn (session 06/11: an ImportError chain
  // hopped across 8 files, defeating the same-file tracker). 5 edit rounds
  // without a passing verification REGARDLESS of file → crossFileRedirect.
  const cb3 = new ChurnBreaker();
  cv = cb3.observe(false, ["a.py"], true);
  cv = cb3.observe(false, ["b.py"], true);
  cv = cb3.observe(false, ["c.py"], true);
  cv = cb3.observe(false, ["d.py"], true);
  assert(cb3.anyCount === 4 && !cv.crossFileRedirect && !cv.pauseNoteFile, "churn: 4 cross-file rounds silent");
  cv = cb3.observe(false, ["e.py"], true);
  assert(cv.crossFileRedirect === true && !cv.redirectFile, "churn: 5th cross-file edit round → crossFileRedirect");
  assert(cb3.anyCount === 0, "churn: cross-file streak reset after the redirect");
  cv = cb3.observe(false, ["f.py"], true);
  assert(!cv.crossFileRedirect && cb3.anyCount === 1, "churn: counter re-armed after redirect (1/5)");
  cb3.observe(true, [], true); // passing bash → full reset
  assert(cb3.anyCount === 0 && cb3.count === 0, "churn: passing bash resets the cross-file counter too");

  // (t) DupStreakGuard — flavor follows alreadySucceeded; stop at 5
  const dg = new DupStreakGuard();
  let dv = dg.observe(false);
  assert(dv.flavor === "fail" && !dv.stop && dg.count === 1, "dup: 1st dup message → fail flavor, no stop");
  dv = dg.observe(true);
  assert(dv.flavor === "success" && !dv.stop, "dup: success-flavor when the blocked call already succeeded");
  for (let i = 0; i < 2; i++) dv = dg.observe(false);
  assert(!dv.stop && dg.count === 4, "dup: 4 consecutive — still going");
  dv = dg.observe(false);
  assert(dv.stop === true && dv.flavor === "fail" && dg.count === 5, "dup: 5th consecutive → STOP");
  dg.clear();
  const dAfterClear = dg.observe(false);
  assert(dg.count === 1 && dAfterClear.flavor === "fail", "dup: a clean message clears the streak (fresh count from 1)");

  // (u) MalformedGuard — tel-dump site: sample-less nudge quota then rescue
  const mg = new MalformedGuard();
  let mv = mg.observeTelDump("to=python code<|message|>import os");
  assert(mv.inject && mv.inject.includes("WHAT YOU ACTUALLY SENT") && mv.inject.includes("import os"), "malformed tel-dump: feedback quotes the model's own bytes");
  assert(mv.warn && mv.warn.includes("Excerpt:"), "malformed tel-dump: raw excerpt in the ui warn");
  mg.observeTelDump("junk2"); // warn #2 (last)
  mv = mg.observeTelDump("junk3");
  assert(mv.inject && mv.warn === null, "malformed tel-dump: warn capped at 2, feedback continues");
  mg.observeTelDump("j4"); mg.observeTelDump("j5");
  mv = mg.observeTelDump("j6");
  assert(mv.rescueRequested === true && !mv.stop, "malformed tel-dump: streak exhausted → rescue opportunity (not a silent stop)");

  // (v) MalformedGuard — broken-block site: total cap 6, structural on 2 REPEATS
  const mg2 = new MalformedGuard();
  const junk = '<mtool>{"name":"edit","args":';
  mv = mg2.observeBroken([junk], junk, true);
  assert(mv.inject && mv.storeJunk && mv.storeJunk.length <= 300, "malformed broken: sample injected + junk stored (harmony)");
  mv = mg2.observeBroken([junk], junk, true); // 1st REPEAT (2nd identical round)
  assert(mv.inject && !mv.structural, "malformed broken: 1st repeat still generic (original semantics: streak counts repeats)");
  mv = mg2.observeBroken([junk], junk, true); // 2nd REPEAT (3rd identical round)
  assert(mv.structural === true && mv.inject === null && mv.warn && mv.warn.includes("3×"), "malformed broken: 2nd repeat → STRUCTURAL feedback");
  assert(STRUCTURAL_EDIT_FEEDBACK.includes("IDENTICAL malformed tool call"), "malformed: structural text preserved verbatim");
  const mg2b = new MalformedGuard();
  for (let i = 0; i < 4; i++) mv = mg2b.observeBroken(["<mtool>v" + i], "<mtool>v" + i, false); // varied bodies
  assert(mv.rescueRequested === true, "malformed broken: 4th consecutive varied junk → rescue opportunity");
  const mg3 = new MalformedGuard();
  mg3.observeBroken(["<mtool>a"], "<mtool>a", false);
  mg3.observeBroken(["<mtool>b"], "<mtool>b", false); // streak=2
  mg3.noteValid(); // a clean round
  mv = mg3.observeBroken(["<mtool>c"], "<mtool>c", false);
  assert(mv.inject !== null && !mv.rescueRequested, "malformed: valid round resets the STREAK (feedback resumes instead of rescue)");
  mg3.observeBroken(["<mtool>d"], "<mtool>d", false);
  mg3.observeBroken(["<mtool>e"], "<mtool>e", false);
  mv = mg3.observeBroken(["<mtool>f"], "<mtool>f", false); // total=6
  assert(mv.stop === true && mv.stopWarn && mv.stopWarn.includes("6×"), "malformed: turn-TOTAL cap 6 fires even across valid rounds (junk✓→junk alternation proof)");

  // (w) RefusalChallengeGuard — predicate exemptions (VERBATIM semantics)
  const rg = new RefusalChallengeGuard();
  const base = { text: "x", emptyNudges: 0, turnToolCalls: 3, lastRoundHadError: false, hadPriorFailure: false, pendingVerification: false, taskNextStep: null, hasTaskState: false, lastUserText: "اعمل الملف" };
  assert(rg.shouldChallenge({ ...base, matchText: "I'm sorry, but I can't help with that" }) === true, "challenge: give-up mid-work (tools ran) → challenged");
  assert(rg.shouldChallenge({ ...base, matchText: "I'm sorry, but I can't help with that", turnToolCalls: 0 }) === true, "challenge: give-up with zero tools still challenged via the claim clause (original semantics — give-up IS claim-like)");
  assert(rg.shouldChallenge({ ...base, matchText: "تم إصلاح الاختبار بنجاح", turnToolCalls: 0 }) === true, "challenge: completion claim with zero tools → challenged (fabrication)");
  assert(rg.shouldChallenge({ ...base, matchText: "تم إصلاح الاختبار بنجاح", turnToolCalls: 0, lastUserText: "اكتبه هنا في الشات" }) === false, "challenge: PURE-CHAT request → claim reply is legitimate, NOT challenged");
  assert(rg.shouldChallenge({ ...base, matchText: "كل الاختبارات نجحت", lastUserText: "إيه اللي حصل؟" }) === false, "challenge: direct user question exempt (the user is owed an answer)");
  assert(rg.shouldChallenge({ ...base, matchText: "```\nprint('hi')\n```", hasTaskState: true, taskNextStep: "implement the collision handler", turnToolCalls: 0 }) === true, "challenge: zero-tool CODE DUMP (fenced) inside a workspace task → challenged");
  // curly apostrophes are normalized BEFORE the regex in run(); the raw regex stays ASCII-only
  assert(rg.shouldChallenge({ ...base, matchText: "I’m sorry, but I can’t help with that".replace(/[\u2019]/g, "'") }) === true, "challenge: normalized curly apostrophe give-up detected");

  // (x) RefusalChallengeGuard — budget ladder + re-arm on progress
  let d1 = rg.beginChallenge();
  assert(d1.kind === "continue" && d1.unsee === true && !d1.stop, "challenge budget: #1 → continue challenge + UNSEE");
  let d2 = rg.beginChallenge();
  assert(d2.kind === "micro-step" && !d2.stop, "challenge budget: #2 → fresh-start micro-step");
  let d3 = rg.beginChallenge();
  assert(d3.stop === true, "challenge budget: 3rd completion challenge → STOP (completion cap 2)");
  rg.noteProgress(); // progress re-arm (original: completion resets while total<4)
  d3 = rg.beginChallenge();
  assert(d3.stop === false && d3.kind === "continue", "challenge budget: after progress the completion budget is FRESH (live 30/10 fix)");
  const rg2 = new RefusalChallengeGuard();
  rg2.beginChallenge(); rg2.beginChallenge(); // completion=2, total=2
  rg2.noteProgress(); // completion re-armed to 0 (total<4)
  const d4 = rg2.beginChallenge();
  assert(!d4.stop && d4.kind === "continue", "challenge re-arm: progress grants a fresh continue challenge (live 30/10 fix)");
  const rg3 = new RefusalChallengeGuard();
  rg3.beginChallenge(); rg3.beginChallenge(); // completion=2, total=2
  rg3.noteProgress(); // completion→0 (total 2<4)
  rg3.beginChallenge(); // completion=1, total=3
  rg3.beginChallenge(); // completion=2, total=4
  const d5 = rg3.beginChallenge();
  assert(d5.stop === true && d5.warn && d5.warn.includes("rephrase"), "challenge: hard total cap 4 → honest stop");

  // (y) AdvisoryGuard — redirect ladder + progress re-arm
  const ag = new AdvisoryGuard();
  let av = ag.observe();
  assert(!av.stop && av.redirectN === 1, "advisory: 1st redirect (1/2)");
  av = ag.observe();
  assert(!av.stop && av.redirectN === 2, "advisory: 2nd redirect (2/2)");
  av = ag.observe();
  assert(av.stop === true && av.redirectN === 0, "advisory: 3rd → STOP (honest unverified is run()'s job)");
  ag.noteProgress(); // a real tool round executed
  av = ag.observe();
  assert(!av.stop && av.redirectN === 1, "advisory: progress re-arms the budget (1/2 again)");

  console.log(`\nguards: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
