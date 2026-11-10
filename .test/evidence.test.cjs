/* evidence — Phase 2 contract tests: ONE source of truth for tool-output
 * classification. Each dialect (round failure / bookkeeping / ledger /
 * success stamp / command classes) is pinned here so a future fix lands in
 * ONE place without silently shifting another site's semantics — and the
 * re-exports from agent.js are identity-checked against this module so the
 * dialects can never drift apart by accident. */
const ev = require("../dist/agent/evidence.js");
const { DIAGNOSTIC_CMD_RE: fromAgent } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (c, n) => { if (c) { pass++; console.log("PASS  " + n); } else { fail++; console.log("FAIL  " + n); } };

const OK = "stdout:\nok\nexit code: 0 (success)";
const RED = "stdout:\n=== FAILURES ===\nexit code: 1 (FAILED)";
const TRACE = "Traceback (most recent call last):\n  File \"app.py\", line 9\nValueError: bad\nexit code: 1 (FAILED)";
const NOOP = "ERROR: NO-OP WRITE REJECTED — content identical";

(async () => {
  /* identity: agent.js re-export is THE SAME regex object (no drift) */
  assert(fromAgent === ev.DIAGNOSTIC_CMD_RE, "identity: agent re-export === evidence regex");

  /* ── exitOk — the ONE success stamp ─────────────────────────────────── */
  assert(ev.exitOk(OK) === true, "exitOk: canonical stamp");
  assert(ev.exitOk(RED) === false, "exitOk: non-zero never ok");
  assert(ev.exitOk("exit code: 0") === false, "exitOk: bare 0 without the stamp is NOT ok (stamp contract)");

  /* ── outputFailed — the ledger-free dialect (dup guard) ─────────────── */
  assert(ev.outputFailed("ERROR: oldString not found") === true, "outputFailed: ERROR marker");
  assert(ev.outputFailed(RED) === true, "outputFailed: non-zero exit");
  assert(ev.outputFailed(OK) === false, "outputFailed: success clean");
  assert(ev.outputFailed(NOOP) === true, "outputFailed: NO-OP note still counts HERE (dialect parity)");

  /* ── roundHasFailureSig — the round dialect ─────────────────────────── */
  assert(ev.roundHasFailureSig([OK]) === false, "roundHasFailure: success clean");
  assert(ev.roundHasFailureSig([NOOP]) === false, "roundHasFailure: NO-OP rejection EXCLUDED");
  assert(ev.roundHasFailureSig(["exit code: 0"]) === false, "roundHasFailure: bare 0 not failed");
  assert(ev.roundHasFailureSig([TRACE]) === true, "roundHasFailure: traceback counts");
  assert(ev.roundHasFailureSig(["some test output\nFAILED tests/test_x.py"]) === true, "roundHasFailure: bare FAILED word counts");
  assert(ev.roundHasFailureSig(["all good\nFAILED? no — the word only"]) === true,
    "roundHasFailure: \\bFAILED\\b is blunt (KNOWN dialect behavior, pinned)");

  /* ── currentRoundFailedSig — the broadest bookkeeping dialect ───────── */
  assert(ev.currentRoundFailedSig(["exit code: 0 (success)"]) === false, "currentRoundFailed: success clean");
  assert(ev.currentRoundFailedSig(["=== FAILURES ==="]) === true, "currentRoundFailed: FAILURES banner alone counts");
  assert(ev.currentRoundFailedSig(["AssertionError: expected 2 got 3"]) === true, "currentRoundFailed: AssertionError alone counts");
  assert(ev.currentRoundFailedSig(["FAILED (2 subtests)"]) === true, "currentRoundFailed: FAILED( form counts");
  assert(ev.currentRoundFailedSig([NOOP]) === false, "currentRoundFailed: NO-OP rejection excluded");

  /* ── ledgerFailed — the successSig booking dialect ──────────────────── */
  assert(ev.ledgerFailed(OK) === false, "ledgerFailed: success books");
  assert(ev.ledgerFailed("exit code: 12 (FAILED)") === true, "ledgerFailed: multi-digit non-zero books as failed");
  assert(ev.ledgerFailed("ERROR: x") === true, "ledgerFailed: ERROR books as failed");
  assert(ev.ledgerFailed("exit code: 0") === false, "ledgerFailed: bare 0 books (dialect parity — [1-9] only)");

  /* ── bashSucceededIn ────────────────────────────────────────────────── */
  assert(ev.bashSucceededIn(["exit code: 1 (FAILED)", OK]) === true, "bashSucceededIn: any success stamps the round");
  assert(ev.bashSucceededIn([RED]) === false, "bashSucceededIn: all-red round");

  /* ── command classes ────────────────────────────────────────────────── */
  assert(ev.VERIFICATION_CMD_RE.test("node --test tests/x.test.js") === true, "VERIFICATION: node --test");
  assert(ev.VERIFICATION_CMD_RE.test("python -m compileall -q .") === true, "VERIFICATION: compileall");
  assert(ev.VERIFICATION_CMD_RE.test("npm run typecheck") === true, "VERIFICATION: typecheck");
  assert(ev.VERIFICATION_CMD_RE.test("python tests/_diag.py") === false, "VERIFICATION: arbitrary script NOT verification");
  assert(ev.TEST_CMD_RE.test("python -m pytest -x") === true, "TEST: pytest");
  assert(ev.TEST_CMD_RE.test("python -m compileall -q .") === false, "TEST: compileall is NOT a test suite (truncation dialect)");

  console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
