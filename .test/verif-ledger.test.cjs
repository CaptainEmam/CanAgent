/* verification-ledger — Phase 1d unit vectors: the per-round failure/
 * verification state transitions, extracted VERBATIM from run()'s
 * toolsExecuted block. These are the subtlest pure rules in the loop
 * (T5 semantics, read-only-never-clears, syntax/import carve-outs) and
 * had no direct unit coverage before — only emergent loop behavior. */
const {
  reconcileRoundOutcome,
  reconcileVerificationSuccess,
} = require("../dist/agent/verification-ledger.js");

let pass = 0, fail = 0;
const assert = (c, n) => { if (c) { pass++; console.log("PASS  " + n); } else { fail++; console.log("FAIL  " + n); } };

const bash = (command) => ({ name: "bash", args: { command } });
const OK = "stdout:\nok\nexit code: 0 (success)";
const RED = "stdout:\n=== FAILURES ===\nexit code: 1 (FAILED)";
const state = (o = {}) => ({ lastRoundHadError: false, hadPriorFailure: false, pendingVerification: false, ...o });

(async () => {
  /* ── reconcileRoundOutcome ──────────────────────────────────────────── */
  // T5: a failing round escalates everything (both families)
  {
    const s = state();
    reconcileRoundOutcome(s, { roundCalls: [bash("pytest -x")], roundOutputs: [RED], currentRoundFailed: true });
    assert(s.lastRoundHadError && s.hadPriorFailure && !s.pendingVerification,
      "failing round: escalate + clear pendingVerification (harmony)");
    const s2 = state();
    reconcileRoundOutcome(s2, { roundCalls: [bash("pytest -x")], roundOutputs: [RED], currentRoundFailed: true });
    assert(s2.lastRoundHadError && s2.hadPriorFailure && !s2.pendingVerification,
      "failing round: escalate + clear pendingVerification (legacy)");
  }
  // read-only round NEVER clears an active failure (harmony)
  {
    const s = state({ lastRoundHadError: true, hadPriorFailure: true });
    reconcileRoundOutcome(s, { roundCalls: [{ name: "read", args: { path: "x" } }], roundOutputs: [OK], currentRoundFailed: false });
    assert(s.lastRoundHadError === true && s.hadPriorFailure === true,
      "read-only after failure: HOLDS the failure state (T5, harmony)");
  }
  // a PASSING bash clears an active failure (harmony) — advisory interceptor must not re-arm
  {
    const s = state({ lastRoundHadError: true, hadPriorFailure: true, pendingVerification: true });
    reconcileRoundOutcome(s, { roundCalls: [bash("python app.py")], roundOutputs: [OK], currentRoundFailed: false });
    assert(!s.lastRoundHadError && !s.hadPriorFailure && !s.pendingVerification,
      "passing bash clears the failure state (harmony)");
  }
  // UNIFIED (live 10/11 RCA): legacy branch now mirrors harmony — a clean
  // round with a passing bash clears hadPriorFailure (was: kept it forever,
  // causing the report↔challenge ping-pong on qwen/gemma models)
  {
    const s = state({ lastRoundHadError: true, hadPriorFailure: true });
    reconcileRoundOutcome(s, { roundCalls: [], roundOutputs: [], currentRoundFailed: false, });
    assert(s.lastRoundHadError === false && s.hadPriorFailure === true,
      "legacy: clean round with NO passing bash clears lastRoundHadError, keeps hadPriorFailure");
    const s2 = state({ lastRoundHadError: true, hadPriorFailure: true });
    reconcileRoundOutcome(s2, { roundCalls: [bash("python app.py")], roundOutputs: [OK], currentRoundFailed: false, });
    assert(s2.lastRoundHadError === false && s2.hadPriorFailure === false,
      "legacy: PASSING bash clears hadPriorFailure (the live ping-pong fix)");
    const s3 = state({ lastRoundHadError: true, hadPriorFailure: true });
    reconcileRoundOutcome(s3, { roundCalls: [{ name: "read", args: { path: "x" } }], roundOutputs: [OK], currentRoundFailed: false, });
    assert(s3.lastRoundHadError === true && s3.hadPriorFailure === true,
      "legacy: read-only after failure HOLDS the failure state (harmony parity)");
  }

  /* ── reconcileVerificationSuccess ───────────────────────────────────── */
  // a REAL passing test counts + clears the full failure state (supervisor)
  {
    const s = state({ pendingVerification: true, hadPriorFailure: true, lastRoundHadError: true });
    const r = reconcileVerificationSuccess(s, { roundCalls: [bash("node --test tests/x.test.js")], roundOutputs: [OK], supervisorGuards: true });
    assert(r.success === true, "supervisor: real test success classified");
    assert(!r.cleared.pendingVerification && !r.cleared.hadPriorFailure && !r.cleared.lastRoundHadError,
      "supervisor: success clears pendingVerification + hadPriorFailure + lastRoundHadError");
  }
  // syntax check NEVER counts as verification
  {
    const r = reconcileVerificationSuccess(state({ pendingVerification: true }), {
      roundCalls: [bash("python -m py_compile app.py")], roundOutputs: [OK], supervisorGuards: true,
    });
    assert(r.success === false && r.cleared.pendingVerification === true,
      "syntax check: not verification (live bug: locked red files as verified)");
  }
  // bare import probe NEVER counts as verification
  {
    const r = reconcileVerificationSuccess(state({ pendingVerification: true }), {
      roundCalls: [bash('python -c "import app.main"')], roundOutputs: [OK], supervisorGuards: true,
    });
    assert(r.success === false, "import-only probe: not verification");
  }
  // a passing exit code with FAILURES in the output NEVER counts
  {
    const r = reconcileVerificationSuccess(state(), {
      roundCalls: [bash("node --test tests/x.test.js")],
      roundOutputs: ["ok\nexit code: 0 (success)\n=== FAILURES ===\nAssertionError"],
      supervisorGuards: true,
    });
    assert(r.success === false, "exit 0 with FAILURES text: not verification");
  }
  // legacy branch: clears pending+hadPrior but NOT lastRoundHadError; no success concept
  {
    const s = state({ pendingVerification: true, hadPriorFailure: true, lastRoundHadError: true });
    const r = reconcileVerificationSuccess(s, { roundCalls: [bash("python app.py")], roundOutputs: [OK], supervisorGuards: false });
    assert(r.success === true, "legacy: bash success classified");
    assert(!r.cleared.pendingVerification && !r.cleared.hadPriorFailure && r.cleared.lastRoundHadError === true,
      "legacy: clears pending+hadPrior, keeps lastRoundHadError (branch parity)");
  }

  console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
