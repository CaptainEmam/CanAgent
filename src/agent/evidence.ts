/* ── Phase 2 (refactor plan, session RCA 10/11): EVIDENCE ────────────────
 * ONE source of truth for tool-output classification — the exit-code
 * reading, the failure signatures, and the command-class regexes that run(),
 * execToolCall() and the guards previously re-implemented inline (six sites,
 * three dialects of "did this fail?"). Every predicate and regex here is
 * moved VERBATIM from its original site — zero behavior change. The value:
 * a locale/shell-format drift or a false-positive fix lands in ONE place,
 * with contract tests pinning each dialect.
 * Ownership: output/command classification lives HERE. New evidence rules
 * go here — never back inline. */

/* ── command-class regexes (moved VERBATIM from agent.ts) ─────────────── */

/** Bash commands that ARE test suites — their summaries live at the END of
 *  the output, so truncation must keep head + tail, not head only. */
export const TEST_CMD_RE =
  /\b(pytest|py\.test|unittest|nose2|tox|vitest|jest|mocha|playwright test|npm (run |ci )?test|yarn test|node --test|cargo test|go test|gradle test|mvn test|dotnet test|make test)\b|\bnode\s+\S*test\S*/;

/** Python one-liner/script HTTP probes targeting localhost/127.0.0.1 (e.g.
 *  `python -c "import urllib.request; r = urllib.request.urlopen('http://127.0.0.1:8765/'); print(r.status)"`).
 *  Matched alongside curl/iwr local HTTP checks; still requires green exit 0
 *  and non-4xx/5xx/non-traceback output to pass. */
export const PYTHON_LOCAL_HTTP_RE =
  /\bpython(?:3(?:\.\d+)?)?\b[^\n]*(?:urllib\.request|urlopen|requests\.get|http\.client|httpx\.get)[^\n]*(?:127\.0\.0\.1|localhost|\[::1\])/i;

/** Commands whose SUCCESS constitutes real verification of written code —
 *  test suites (TEST_CMD_RE), compile/parse/build/lint checks, and live
 *  localhost HTTP probes (`curl ... http://127.0.0.1:PORT` or Python
 *  `urllib.request`/`requests.get` against `127.0.0.1`/`localhost`). An
 *  arbitrary script run (`python _runner.py` printing diagnostics) is NOT
 *  verification: the live session locked finished files as "verified" after
 *  such a diagnostic passed while the test suite was RED, blocking the fix.
 *  Package 10 (80m session RCA): anchor verification verbs at COMMAND POSITION
 *  (start of string or after &&/||/;/|, optional env vars, optional python -m /
 *  npx / uv run / poetry run) so inline code like `python -c "import pytest..."`
 *  can NEVER hijack VERIFICATION_CMD_RE and trigger bogus red→green passes. */
export const VERIFICATION_CMD_RE =
  /(?:^|(?:&&|\|\||[;&|])\s*)(?:(?:[A-Za-z_]\w*=\S+\s+)*)(?:(?:python(?:3(?:\.\d+)?)?|py)\s+-m\s+|(?:npx|uv\s+run|poetry\s+run)\s+)?(?:pytest|py\.test|unittest|nose2|tox|vitest|jest|mocha|playwright test|npm (?:run |ci )?test|yarn test|pnpm test|node --test|node --check|cargo test|go test|gradle test|mvn test|dotnet test|make test|compileall|py_compile|tsc|ruff check|eslint|mypy|flake8|(?:npm|yarn|pnpm) (?:run )?(?:typecheck|check|lint|build)|(?:vite|next|nuxt|webpack|esbuild|rollup) build)\b|(?:^|(?:&&|\|\||[;&|])\s*)(?:(?:[A-Za-z_]\w*=\S+\s+)*)(?:node\s+\S*test\S*|python(?:3(?:\.\d+)?)?\s+["']?(?:[^\s"'&|;]*[\\/])?(?:test_[^\s\\/"'&|;]*\.py|[^\s\\/"'&|;]+_test\.py|runtests\.py)["']?(?=[\s&|;]|$)|(?:curl|iwr|Invoke-WebRequest)\b[^\n]*(?:127\.0\.0\.1|localhost|\[::1\])|python(?:3(?:\.\d+)?)?\b[^\n]*(?:urllib\.request|urlopen|requests\.get|http\.client|httpx\.get)[^\n]*(?:127\.0\.0\.1|localhost|\[::1\]))/i;

/** R2 (session RCA 10/11): read-only diagnostic commands may be re-run
 *  legitimately — after editing a script, re-running the SAME pytest (or an
 *  import probe) is the intended loop, not churn (live: a REWRITTEN diag
 *  script's re-run was blocked as "already succeeded", killing the one
 *  decisive diagnostic the STOP feedback itself demanded). Only a command at
 *  a COMMAND POSITION (start of input or after &/|/&&) matches — so
 *  `pip install pytest` can never slip through. Mutating commands (installs,
 *  writes) keep the tight 2× cap. */
export const DIAGNOSTIC_CMD_RE =
  /(?:^|[)&|]\s*)(?:pytest|py\.test|python[0-9.]*\s+(?:-m\s+)?(?:pytest|compileall)|python[0-9.]*\s+-[cI]\s|python[0-9.]*\s+(?:tests|test)[\\/]|node\s+(?:-e|-p)\s|git\s+(?:status|diff|log|show)|npm\s+(?:run\s+)?test\b|vitest|jest|mocha)/;

/** LIVE 10/11 (calculator session RCA): the plan gate locked file mutations
 *  until the task state was recorded — but `pip install` slipped through the
 *  bash side and ran BEFORE the plan. Package installation is a mutating,
 *  environment-shaping action; it belongs behind the same gate. A pure query
 *  (`pip show`, `pip list`) never matches — only the install/add verbs do. */
export const INSTALL_CMD_RE =
  /\b(?:pip[0-9]*|uv)\s+(?:install|add)\b|\b(?:npm|yarn|pnpm)\s+(?:install|add|ci)\b|\bapt(?:-get)?\s+install\b|\bchoco\s+install\b|\bwinget\s+install\b/;

/* ── output predicates (moved VERBATIM from their inline sites) ───────── */

/** Build a compact UI outputPreview for bash/test runs (≤ ~750 chars).
 *  Keeps head + tail AND preserves the last matching test-summary line if a
 *  trailing stderr warning block pushed it out of the tail window. */
const TEST_SUMMARY_LINE_RE =
  /\b(?:\d+\s+passed(?:,\s*\d+\s+failed)?|\d+\s+failed|\d+\s+errors?|Ran\s+\d+\s+tests?|Tests:\s+\d+|\d+\s+passing)\b/i;

/** Strip leading Python/pytest deprecation warning boilerplate when building a
 *  compact preview head so real failure tracebacks / FAILED lines stay visible
 *  instead of being pushed out by e.g. `PytestDeprecationWarning` (80m RCA). */
const LEADING_WARNING_LINE_RE =
  /^(?:stdout:|stderr:|.*(?:PytestDeprecationWarning|DeprecationWarning|PendingDeprecationWarning|UserWarning|FutureWarning):.*|The event loop scope for asynchronous fixtures.*|Future versions of pytest-asyncio.*|Set the default fixture loop scope.*|Valid fixture loop scopes.*|warnings\.warn\(.*\)|.*asyncio_default_fixture_loop_scope.*)$/i;

function previewHeadClean(s: string): string {
  const lines = s.split(/\r?\n/);
  let firstReal = 0;
  let sawWarning = false;
  while (firstReal < lines.length) {
    const trimmed = lines[firstReal].trim();
    if (!trimmed) { firstReal++; continue; }
    // Package 21 Phase C: allow leading `<mresult ...>` wrapper tag as well as
    // `stdout:` / `stderr:` lines before a warning block
    if (!sawWarning && (/^<mresult\b[^>]*>$/i.test(trimmed) || /^(?:stdout|stderr):$/i.test(trimmed))) {
      firstReal++;
      continue;
    }
    if (/(?:PytestDeprecationWarning|DeprecationWarning|PendingDeprecationWarning|asyncio_default_fixture_loop_scope)/i.test(trimmed)) {
      sawWarning = true;
      firstReal++;
      continue;
    }
    if (sawWarning && LEADING_WARNING_LINE_RE.test(trimmed)) {
      firstReal++;
      continue;
    }
    break;
  }
  if (sawWarning && firstReal < lines.length) {
    const body = lines.slice(firstReal).join("\n").trimStart();
    if (body.length >= 20) return body.slice(0, 350);
  }
  return s.slice(0, 350);
}

export function buildBashOutputPreview(output: string): string {
  const s = String(output ?? "");
  if (s.length <= 600) {
    // Even on short outputs, surface real errors ahead of pytest deprecation boilerplate
    const cleaned = previewHeadClean(s);
    if (cleaned !== s.slice(0, 350) && /(?:FAILED|Error:|AssertionError|Traceback)/i.test(s)) {
      const idx = s.indexOf(cleaned.slice(0, 40));
      if (idx > 0) return s.slice(idx);
    }
    return s;
  }
  const head = previewHeadClean(s);
  const tail = s.slice(-250);
  const kept = head + "\n" + tail;
  if (!TEST_SUMMARY_LINE_RE.test(kept)) {
    const lines = s.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const ln = lines[i].trim();
      if (ln && TEST_SUMMARY_LINE_RE.test(ln)) {
        return head + "\n…(mid output elided)…\n" + ln.slice(0, 140) + "\n…\n" + tail;
      }
    }
  }
  return head + "\n…(mid output elided)…\n" + tail;
}

/** The bash tool's success stamp (the ONE canonical success marker). */
export function exitOk(output: string): boolean {
  return output.includes("exit code: 0 (success)");
}

/** True ONLY when a verification command both exited 0 AND shows no test/error
 *  failure signatures (guards against `pytest ... | findstr FAILED` where the
 *  pipe's last command exits 0 while pytest actually failed) AND did NOT report
 *  a zero-passed / all-skipped test run (e.g. `32 skipped` or `collected 0 items`,
 *  which exits 0 in pytest without verifying any code — 80m session RCA R034). */
export function verificationOutputOk(output: string): boolean {
  if (!exitOk(output)) return false;
  // Session 88 deep RCA (Fix #2): zero-failure summary counters like
  // "Results: 33 passed, 0 failed, 33 total" or "failed: 0" MUST NOT trip
  // the `\bFAILED\b` guard below. Scrub ONLY explicit zero-failure phrases
  // before testing for real failure signatures.
  const scrubbed = output.replace(
    /\b0\s+(?:tests?\s+)?failed\b|\bfailed\s*[:=]\s*0\b|\b0\s+failures?\b/gi,
    "",
  );
  if (
    /(?:===+\s*(?:FAILURES|ERRORS)\s*===+|\bFAILED\s*\(|\bFAILED\b|\bAssertionError\b|\bSyntaxError\s*:|Traceback \(most recent call last\):|\b(?:ConnectionRefusedError|HTTPError|URLError)\b|\bStatus:\s*[45]\d\d\b|HTTP\/[\d.]+\s+[45]\d\d\b)/i.test(
      scrubbed,
    )
  ) {
    return false;
  }
  const hasZeroPassedSuite =
    /\b(?:no tests ran|collected 0 items|0 passed|Ran 0 tests|0 passing)\b/i.test(output) ||
    (/\b[1-9]\d*\s+skipped\b/i.test(output) && !/\b[1-9]\d*\s+passed\b/i.test(output));
  return !hasZeroPassedSuite;
}

/** VERBATIM from run()'s anti-repetition `failed` helper: a hard ERROR
 *  marker or a non-zero exit code. NOTE: "ERROR:" inside a NO-OP-WRITE
 *  notice still counts here — the NO-OP exclusion lives only in the
 *  roundHasFailureSig dialect (parity with the original). */
export function outputFailed(output: string): boolean {
  return /(^|\n)ERROR:/.test(output) || /exit code: (?!0\b)/.test(output);
}

/** True when a tool output is a navigation/guardrail/syntax-lint refusal (not a
 *  code or runtime failure): NO-OP write, maxTokens cutoff, unwindowed large-file
 *  `read` refusal, or pre-execution Windows POSIX linter rejection. Keeping these
 *  out of round failure ledgers prevents false `STOP EDITING` / `CHURN_PAUSE` /
 *  `12 consecutive failing rounds` triggers on non-executed lint refusals. */
export function isNonFailureRefusal(o: string): boolean {
  return (
    o.includes("NO-OP WRITE REJECTED") ||
    o.includes("was CUT OFF mid-string by the output token ceiling") ||
    (o.includes("REFUSED:") && o.includes("To read the entire file anyway")) ||
    (o.includes("ERROR: REJECTED:") && o.includes("was NOT executed")) ||
    o.includes("REFUSED (TAINTED SECRET GUARD)")
  );
}

/** VERBATIM from run()'s roundHasFailure: the ROUND-level failure dialect —
 *  deliberately BROADER than outputFailed (FAILED summaries and tracebacks
 *  count even when the exit stamp was truncated away), and it EXCLUDES non-code
 *  guardrail refusals (NO-OP write, maxTokens cutoff, unwindowed read refusal). */
export function roundHasFailureSig(outputs: string[]): boolean {
  return outputs.some((o) =>
    (/(^|\n)ERROR:/.test(o) && !isNonFailureRefusal(o)) ||
    /exit code: (?!0\b)/.test(o) ||
    /\bFAILED\b/.test(o) ||
    /Traceback \(most recent call last\):/.test(o) ||
    /\[DOM HEALTH\]\s*ISSUES DETECTED/i.test(o),
  );
}

/** VERBATIM from run()'s currentRoundFailed: the BOOKKEEPING dialect — the
 *  broadest one (adds the FAILURES banner, FAILED( and AssertionError
 *  markers) because it drives the failure-state ledger and verification
 *  nudges, where under-counting is the dangerous direction. Excludes non-code
 *  guardrail refusals (NO-OP write, maxTokens cutoff, unwindowed read refusal). */
export function currentRoundFailedSig(outputs: string[]): boolean {
  return outputs.some((o) =>
    (/(^|\n)ERROR:/.test(o) && !isNonFailureRefusal(o)) ||
    /exit code: (?!0\b)/.test(o) ||
    /===+ FAILURES ===+/.test(o) ||
    /\bFAILED\s*\(/.test(o) ||
    /\bFAILED\b/.test(o) ||
    /\bAssertionError\b/.test(o) ||
    /Traceback \(most recent call last\):/.test(o) ||
    /\[DOM HEALTH\]\s*ISSUES DETECTED/i.test(o),
  );
}

/** VERBATIM from execToolCall's successSig booking check: the LEDGER
 *  dialect — a call that errored (ERROR:) or exited non-zero is never
 *  booked as a success signature. */
export function ledgerFailed(output: string): boolean {
  return /(^|\n)ERROR:|exit code: [1-9]/.test(output);
}

/** VERBATIM from run()'s bashSucceeded: ANY bash output in the round
 *  carries the success stamp. */
export function bashSucceededIn(outputs: string[]): boolean {
  return outputs.some(exitOk);
}

/* ── EVIDENCE-GATED COMPLETION (bench 0, run A-2, 2026-11-13) ──────────────
 * The final reply can DEGENERATE: empty, or a leaked special token like
 * <|mask_start|> (the model died mid-decode — the "text" is not a summary;
 * live: A-2's closing round was exactly this and still reported completed
 * while the disk held 19 lines, not 20). A degenerate reply only counts as
 * `completed` when the disk still carries GREEN evidence from AFTER the last
 * successful mutation (reality-anchor); otherwise: empty-response. ── */
export const DEGENERATE_FINAL_RE = /<\|[a-z_][a-z0-9_]{0,30}\|>/i;

export type DegenerateVerdict = "completed" | "empty-response";

export function classifyDegenerateFinal(
  text: string,
  lastGreenStep: number,
  editsAfterGreen: number,
): DegenerateVerdict {
  const degenerate = !text.trim() || DEGENERATE_FINAL_RE.test(text);
  if (!degenerate) return "completed";
  const greenAfterEdits = lastGreenStep >= 0 && editsAfterGreen === 0;
  return greenAfterEdits ? "completed" : "empty-response";
}

/** COLLAPSE RECOVERY evidence (item 3): summarize <mtool> blocks found inside
 *  the THINKING channel — they are logged as tool-in-thought, never executed. */
export function thoughtToolSummary(reasoning: string): string {
  const calls = extractThoughtCalls(reasoning);
  if (!calls.length) return "(none)";
  return calls
    .slice(0, 3)
    .map((c) => `${c.name}(${JSON.stringify(c.args).slice(0, 80)})`)
    .join("; ") + (calls.length > 3 ? ` (+${calls.length - 3} more)` : "");
}

function extractThoughtCalls(reasoning: string): Array<{ name: string; args: unknown }> {
  const out: Array<{ name: string; args: unknown }> = [];
  for (const m of reasoning.matchAll(/<mtool>\s*([\s\S]*?)\s*<\/mtool>/g)) {
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && typeof parsed.name === "string") out.push({ name: parsed.name, args: parsed.args ?? {} });
    } catch { /* junk thought block — still evidence of the leak */ }
  }
  return out;
}
