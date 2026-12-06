/* ── A1 — Guard extraction (Pipeline architecture — AUDIT A1) ──────────
 * Every guard becomes a self-contained unit with its own state and tests,
 * wired into run() as a pure transition instead of loose counters tangled
 * into one god-function. New guards go HERE — never back into run().
 *
 * First extraction (live-proven, moved VERBATIM from run()): the bash
 * command-loop guard. */
import { exitOk } from "./evidence"; // Phase 2: the ONE success stamp

export interface GuardVerdict {
  /** end the turn (repeat cap reached) */
  block: boolean;
  /** feedback message to push as a user-role harness notice (or null) */
  inject: string | null;
  /** ui warning line (or null) */
  warn: string | null;
}

const NO_VERDICT: GuardVerdict = { block: false, inject: null, warn: null };

/** First-error excerpt for guard feedback (moved verbatim from agent.ts). */
export function firstErrorExcerpt(output: string): string {
  const lines = (output || "").split("\n");
  let start = lines.findIndex((l) => /Traceback|assert|FAILED|Error|error|Exception/i.test(l));
  if (start < 0) start = 0;
  return lines.slice(start, start + 6).join("\n").trim().slice(0, 700) || "(no output captured)";
}

/** COMMAND-LOOP GUARD (live-proven): the same bash command failing with the
 *  SAME error signature twice injects the real error as feedback ("fix THIS,
 *  stop guessing"); 4 identical failures block the turn. A success clears
 *  the streak; run() also resets it after a round that touched code. */
export class CommandLoopGuard {
  private lastCmd = "";
  private lastSig = "";
  private streak = 0;

  reset(): void {
    this.lastCmd = "";
    this.lastSig = "";
    this.streak = 0;
  }

  get count(): number {
    return this.streak;
  }

  /** The command currently being tracked (for pre-execution blocks). */
  get lastCommand(): string {
    return this.lastCmd;
  }

  /** Transition for ONE executed bash call. `output` is the tool result. */
  observe(cmd: string, output: string): GuardVerdict {
    const trimmed = String(cmd || "").trim();
    const isSuccess = exitOk(output); // Phase 2: the ONE success stamp
    if (isSuccess) {
      this.reset();
      return { ...NO_VERDICT };
    }
    const codeMatch = output.match(/exit code: (\d+|[?])/);
    const errMatch = output.match(/ERROR:[^\n]+/)?.[0];
    const sig = codeMatch ? `code:${codeMatch[1]}` : (errMatch || output.slice(0, 100)).trim();

    if (trimmed && trimmed === this.lastCmd && sig === this.lastSig) {
      this.streak++;
    } else {
      this.lastCmd = trimmed;
      this.lastSig = sig;
      this.streak = 1;
    }

    if (this.streak >= 4) {
      return {
        block: true,
        inject: null,
        warn: "⚠ [command loop] same failed command repeated 4× — stopped",
      };
    }
    if (this.streak >= 2) {
      return {
        block: false,
        inject:
          "[system harness notice: automated guard, NOT user text] [command loop detected] Running the exact same failed command is forbidden. " +
          "THE REAL FAILURE from your last run (stop guessing — fix THIS):\n" +
          firstErrorExcerpt(output) +
          "\nFix THIS error now: use read on the exact file/line the error names, then edit with text copied EXACTLY from the read output (never invent oldString). " +
          "If a module/dependency is missing, install it with pip first, then run the tests again.",
        warn: "⚠ [command loop] same failed bash command ×2 — real-error feedback sent",
      };
    }
    return { ...NO_VERDICT };
  }
}

/** HANG GUARD (live 01/11 19:33: EVERY bash command hung to its timeout —
 *  the model read the ambiguous `signal SIGTERM` as an environment failure,
 *  tried wild python workarounds and burned the session). The bash tool now
 *  reports the kill cause honestly (`killed: TOOL TIMEOUT`), and THIS guard
 *  turns the pattern into fast, honest handling:
 *  1st hang → 30s fast-fail budget for the next attempts (diagnose in
 *             seconds, not 2min per probe)
 *  2nd hang → diagnosis injected: the SHELL is stuck, not the code — do not
 *             retry bash; continue with non-shell work or state it plainly
 *  3rd hang → the turn ends with outcome=environment-stalled (never a fake
 *             "completed" after a dead-shell spiral) */
export interface HangVerdict {
  /** end the turn with outcome=environment-stalled */
  stall: boolean;
  /** feedback message to push as a user-role harness notice (or null) */
  inject: string | null;
  /** ui warning line (or null) */
  warn: string | null;
  /** cap for the NEXT bash attempts while a hang is suspected */
  slowTimeoutMs: number | null;
}

const NO_HANG: HangVerdict = { stall: false, inject: null, warn: null, slowTimeoutMs: null };
export const HANG_FAST_FAIL_MS = 30_000;

export class HangGuard {
  private streak = 0;

  reset(): void {
    this.streak = 0;
  }

  get count(): number {
    return this.streak;
  }

  /** True while ANY hang was seen this turn — bash attempts run fast-fail. */
  get suspected(): boolean {
    return this.streak >= 1;
  }

  /** Transition for ONE bash tool result. Anything but a TOOL-TIMEOUT kill
   *  (success, normal failure, user stop, external kill) resets the streak. */
  observe(output: string): HangVerdict {
    const timedOut = /killed: TOOL TIMEOUT/.test(output);
    if (!timedOut) {
      this.reset();
      return { ...NO_HANG };
    }
    this.streak++;
    if (this.streak === 1) {
      return {
        ...NO_HANG,
        warn: "⚠ [hang watch] command hung to timeout — next attempts capped at 30s fast-fail",
        slowTimeoutMs: HANG_FAST_FAIL_MS,
      };
    }
    if (this.streak === 2) {
      return {
        stall: false,
        warn: "⚠ [hang watch] 2nd consecutive hang — shell environment looks stuck",
        inject:
          "[system harness notice: automated guard, NOT user text] [command hang] TWO consecutive commands hung until timeout. " +
          "Do NOT blindly re-run the same command. First check whether YOUR CODE/TESTS are blocking headless execution: " +
          "GUI modal dialogs (tkinter messagebox.showerror/showinfo/ask*), unclosed event loops (mainloop()), interactive input(), infinite loops, or a non-detached server — mock GUI dialogs or fix the blocking call before re-running. " +
          "Only if even a trivial command (like `python -c \"print(1)\"`) hangs is the shell environment itself stuck — report it plainly instead of retrying.",
        slowTimeoutMs: HANG_FAST_FAIL_MS,
      };
    }
    return {
      stall: true,
      warn: "⚠ [hang watch] 3 commands hung consecutively — turn ended honestly",
      inject: null,
      slowTimeoutMs: HANG_FAST_FAIL_MS,
    };
  }
}

/* ── A1-3 — RoundFailureGuard (extracted VERBATIM from run()) ───────────
 * Two round-level pattern guards that shared one observation point:
 * - PERSISTENT: every output of the round failed, round after round (the
 *   args change every round so identical-call guards stay silent — real
 *   case: 45+ blind-fix rounds on one error). Feedback at 6 (once), stop 12.
 * - REPEAT: the IDENTICAL round signature (name+args of every call) failing
 *   again. Feedback at 2, stop 4.
 * Events preserve the original emission order (inject then warn per hit). */
export const REPEAT_FEEDBACK =
  "STOP: you have now issued the SAME tool call(s) AGAIN and they failed AGAIN.\n" +
  "Identical repetition can never succeed. Change strategy NOW:\n" +
  "- oldString not found / identical → read the exact region of the file first, then make the change much SMALLER (a few lines).\n" +
  "- JSON CUT OFF → split the content over several edit/write calls instead of one giant call.\n" +
  "- command failed → fix the syntax for the platform (Windows = cmd.exe) or run a simpler diagnostic first and read its FULL output.\n" +
  "Never repeat your previous call verbatim.";

export const PERSISTENT_FAILURE_FEEDBACK =
  "[system harness notice: automated guard, NOT user text]\n" +
  "STOP EDITING. You have now failed MANY consecutive rounds on the same error — your hypothesis loop is not working.\n" +
  "Diagnose FIRST with ONE focused check that prints the FULL untruncated error:\n" +
  "- Import/Startup/Runtime errors: reproduce the single failing import or function call directly so the exact file, line, and exception print cleanly.\n" +
  "- Test failures: run ONLY the single failing test (`pytest -x --tb=short -W ignore::DeprecationWarning -q <test>`) and read the FIRST traceback frames completely.\n" +
  "- Environment/Dependency errors (missing native DLLs, version quirks): do NOT keep installing unrelated or conflicting packages — adapt using libraries that already work in this environment.\n" +
  "Then state the exact failing file:line:symbol in one line, and make ONE targeted change on THAT spot.";

export interface GuardEvent {
  type: "inject" | "warn";
  text: string;
}

export interface RoundFailureVerdict {
  /** end the turn (a cap was reached) */
  stop: boolean;
  events: GuardEvent[];
  /** STRUCTURED REFLECTION hand-off: this failing round was an IDENTICAL
   *  repeat of the previous one — the repeat guard owns that pathology
   *  (strategy feedback + hard stop); the reflection gate arms only for
   *  DISTINCT wandering attempts. */
  repeat: boolean;
}

/** Package 12 Phase A + Package 22 Phase B (Progressive Failures): extract a
 *  canonical `file:line|ExceptionType` (or pytest `nodeid|ExceptionType`)
 *  fingerprint from round tool outputs so RoundFailureGuard can distinguish
 *  genuine forward refactor progress from being stuck on the same error.
 *  Package 22-B: strips `=== warnings summary ===` and deprecation warning
 *  boilerplate first (so e.g. `app/main.py:13` warnings never poison `loc`),
 *  and prioritizes pytest `FAILED`/`ERROR <nodeid> - <Exception>` summary lines
 *  so `--tb=short` and `--tb=long` produce the exact same fingerprint. */
export function extractErrorFingerprint(outputs: string[]): string {
  const rawJoined = outputs.join("\n");
  if (!rawJoined.trim()) return "";

  // Strip `=== warnings summary ===` blocks and standalone deprecation warning lines
  const withoutWarningsSection = rawJoined.replace(
    /^={3,}\s*warnings summary\s*={3,}[\s\S]*?(?=^={3,}\s*(?:short test summary info|FAILURES|ERRORS|\d+\s+(?:failed|passed|errors?))|\nexit code:|$)/gim,
    "",
  );
  const joined = withoutWarningsSection
    .split(/\r?\n/)
    .filter(
      (ln) =>
        !/(?:PytestDeprecationWarning|DeprecationWarning|PendingDeprecationWarning|UserWarning|FutureWarning)\b/i.test(
          ln,
        ),
    )
    .join("\n");
  if (!joined.trim()) return "";

  const normLoc = (rawFile: string, line: string): string => {
    const clean = rawFile.replace(/\\/g, "/").replace(/^["']|["']$/g, "").trim();
    const segs = clean.split("/").filter(Boolean);
    const short = segs.slice(-2).join("/") || clean;
    return `${short}:${line}`;
  };

  const pickException = (text: string): string => {
    const excMatches = [...text.matchAll(/\b([A-Z][A-Za-z0-9_]*(?:Error|Exception|Warning|Greenlet))\b\s*(?::|\(|$|\s)/gm)];
    for (let i = excMatches.length - 1; i >= 0; i--) {
      const candidate = excMatches[i][1];
      if (/DeprecationWarning|UserWarning|FutureWarning|PendingDeprecationWarning/i.test(candidate)) continue;
      return candidate;
    }
    return "";
  };

  // 0) Priority: pytest `FAILED`/`ERROR <nodeid> - <detail>` summary line
  //    (ensures exact parity between --tb=short and --tb=long on the same test).
  const shortSummaryIdx = joined.search(/^={3,}\s*short test summary info\s*={3,}/im);
  const summarySlice = shortSummaryIdx >= 0 ? joined.slice(shortSummaryIdx) : joined;
  const pytestSummaryMatch = /^(?:FAILED|ERROR)\s+([^\s:]+::[^\s]+)(?:\s+-\s+([^\r\n]+))?/m.exec(summarySlice);
  if (pytestSummaryMatch) {
    const nodeLoc = pytestSummaryMatch[1].replace(/\\/g, "/");
    const detail = pytestSummaryMatch[2] ?? "";
    let exc = pickException(detail);
    if (!exc && /\bassert\b/i.test(detail)) exc = "AssertionError";
    if (!exc) {
      // Fall back to `E   ...Error` lines in the cleaned traceback (ignores library internals)
      const eLines = joined
        .split(/\r?\n/)
        .filter((l) => /^E\s+/.test(l))
        .join("\n");
      exc = pickException(eLines) || pickException(joined);
    }
    if (!exc) exc = "TestFailed";
    return `${nodeLoc}|${exc}`;
  }

  // 1) Extract deepest workspace file:line location
  let loc = "";
  const pyTraceFrames: Array<{ file: string; line: string; isLib: boolean }> = [];
  for (const m of joined.matchAll(/File\s+"([^"\r\n]+)",\s*line\s+(\d+)/g)) {
    const f = m[1];
    pyTraceFrames.push({ file: f, line: m[2], isLib: /site-packages|dist-packages|[\\/]lib[\\/]/i.test(f) });
  }
  const preferredPy = [...pyTraceFrames].reverse().find((x) => !x.isLib) ?? pyTraceFrames[pyTraceFrames.length - 1];
  if (preferredPy) {
    loc = normLoc(preferredPy.file, preferredPy.line);
  }
  if (!loc) {
    const colonFrames: Array<{ file: string; line: string; isLib: boolean }> = [];
    for (const m of joined.matchAll(/(?:^|[\s(])([A-Za-z0-9_./\\-]+\.(?:py|ts|tsx|js|jsx|mjs|cjs|go|rs|java|cs|cpp|c)):(\d+)(?::|\b)/gm)) {
      const f = m[1];
      if (/^https?:/i.test(f)) continue;
      colonFrames.push({ file: f, line: m[2], isLib: /site-packages|node_modules|dist-packages/i.test(f) });
    }
    const preferredColon = [...colonFrames].reverse().find((x) => !x.isLib) ?? colonFrames[colonFrames.length - 1];
    if (preferredColon) {
      loc = normLoc(preferredColon.file, preferredColon.line);
    }
  }
  if (!loc) {
    const failedNode = /(?:FAILED|ERROR)\s+([^\s:]+(?:::[^\s]+)+)/.exec(joined);
    if (failedNode) loc = failedNode[1].replace(/\\/g, "/");
  }

  // 2) Extract concrete Exception / Error type (prefer `E   ...` lines, then last real exception)
  const eLines = joined
    .split(/\r?\n/)
    .filter((l) => /^E\s+/.test(l))
    .join("\n");
  let exc = pickException(eLines) || pickException(joined);
  if (!exc) {
    if (/\b\d+\s+skipped\b/i.test(joined) && !/\b[1-9]\d*\s+passed\b/i.test(joined)) exc = "AllSkipped";
    else if (/\b(?:FAILED|ERROR)\b/.test(joined)) exc = "TestFailed";
  }

  if (loc && exc) return `${loc}|${exc}`;
  return loc || exc;
}

/** Deep RCA #4 (Progress-Aware Failure Ceiling): extract the number of passing
 *  tests reported by standard test runners (pytest summary, pytest `-q` dot
 *  progress before `-x` stop like `.................F`, vitest/jest, mocha,
 *  Rust cargo test, Go `--- PASS:`). Returns `null` when no pass count is
 *  observable so callers without test counts keep the exact strict ceiling. */
export function extractPassedCount(outputs: string[]): number | null {
  const joined = outputs.join("\n");
  if (!joined.trim()) return null;

  let best: number | null = null;
  const record = (n: number) => {
    if (Number.isFinite(n) && n >= 0) best = best === null ? n : Math.max(best, n);
  };

  for (const m of joined.matchAll(/\b(\d+)\s+(?:passed|passing)\b/gi)) {
    record(Number(m[1]));
  }
  for (const line of joined.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^[.sSxX]{2,}[FE][.sSxXFE]*(\s+\[\s*\d+%\])?$/.test(trimmed)) {
      const dots = (trimmed.match(/\./g) || []).length;
      if (dots > 0) record(dots);
    }
  }
  const goPasses = (joined.match(/^\s*---\s+PASS:/gm) || []).length;
  if (goPasses > 0) record(goPasses);

  return best;
}

export class RoundFailureGuard {
  private failStreak = 0;
  private totalFailStreak = 0;
  private lastErrorFp = "";
  private repeatFails = 0;
  private lastSig = "";
  private bestPassedCount = 0;
  private progressExtensions = 0;
  /** the just-finished round was an identical repeat of the previous one
   *  (exposed for the reflection hand-off — see RoundFailureVerdict.repeat) */
  private lastWasRepeat = false;
  /** streak value at the last PERSISTENT fire — re-arms every 4 more rounds
   *  instead of the old one-shot (the model ignored the first feedback in a
   *  12-round red loop; the message must come back periodically). */
  private lastPersistentAt = 0;

  reset(): void {
    this.failStreak = 0;
    this.totalFailStreak = 0;
    this.lastErrorFp = "";
    this.repeatFails = 0;
    this.lastSig = "";
    this.bestPassedCount = 0;
    this.progressExtensions = 0;
    this.lastPersistentAt = 0;
  }

  /** Transition for ONE finished round. `sig` = the round's call signature
   *  (name+args joined), `allFailed` = every output of the round failed,
   *  `verified` = the round contained a PASSING verification-class command,
   *  `errorFingerprint` = optional `file:line|ExceptionType` (Package 12-A + 22-B):
   *  - In Red Phase (`redPhase = true`, default): strict ceilings — diagnostic
   *    feedback at 4, same-error stop at 6, progressive total ceiling at 10.
   *  - Outside Red Phase (`redPhase = false`, e.g. pure edit-churn or ad-hoc
   *    terminal commands before tests run): preserves general ceilings (diag 6,
   *    same-error 12, total 20) so ChurnBreaker's 6-fail redirect & 12-fail R5
   *    freeze stay reachable.
   *  `resetTotal` = false when a narrow single-test passed while other test
   *  files remain failed (resets only same-error streak, preserves totalFailStreak). */
  observe(
    sig: string,
    allFailed: boolean,
    verified = false,
    errorFingerprint = "",
    resetTotal = true,
    redPhase = true,
    passedCount: number | null = null,
  ): RoundFailureVerdict {
    const events: GuardEvent[] = [];
    if (verified && !allFailed) {
      if (resetTotal) {
        this.reset();
      } else {
        this.failStreak = 0;
        this.lastErrorFp = "";
        this.repeatFails = 0;
        this.lastSig = "";
      }
      this.lastWasRepeat = false;
      return { stop: false, events, repeat: false };
    }
    if (allFailed) {
      const fp = String(errorFingerprint || "").trim();
      const monotonicProgress =
        resetTotal &&
        passedCount !== null &&
        passedCount > this.bestPassedCount &&
        this.progressExtensions < 25;
      if (monotonicProgress) {
        this.bestPassedCount = passedCount;
        this.progressExtensions++;
        this.totalFailStreak = 1;
        this.failStreak = 1;
        this.lastPersistentAt = 0;
        if (fp) this.lastErrorFp = fp;
      } else {
        this.totalFailStreak++;
        if (fp && this.lastErrorFp && fp !== this.lastErrorFp) {
          // Distinct `file:line + ExceptionType`: genuine forward refactor progress
          this.failStreak = 1;
          this.lastErrorFp = fp;
        } else {
          this.failStreak++;
          if (fp) this.lastErrorFp = fp;
        }
      }
    }
    // mixed round (neither verified nor allFailed): HOLD — no increment, no
    // reset (edits "succeeding" is not progress while the suite stays red).
    const sameCap = redPhase ? 6 : 12;
    const totalCap = redPhase ? 10 : 20;
    const diagStart = redPhase ? 4 : 6;
    const totalDiagStart = redPhase ? 4 : 10;
    if (this.failStreak >= sameCap) {
      events.push({ type: "warn", text: `⚠ ${sameCap} consecutive all-failing rounds — stopped.` });
      return { stop: true, events, repeat: this.lastWasRepeat };
    }
    if (this.totalFailStreak >= totalCap) {
      events.push({ type: "warn", text: `⚠ ${totalCap} consecutive failing rounds (progressive ceiling reached) — stopped.` });
      return { stop: true, events, repeat: this.lastWasRepeat };
    }
    const persistentBasis =
      this.failStreak >= diagStart
        ? this.failStreak
        : this.totalFailStreak >= totalDiagStart
          ? this.totalFailStreak
          : 0;
    if (persistentBasis >= diagStart && persistentBasis - this.lastPersistentAt >= 4) {
      this.lastPersistentAt = persistentBasis;
      events.push({ type: "inject", text: PERSISTENT_FAILURE_FEEDBACK });
      events.push({ type: "warn", text: "⚠ " + persistentBasis + " consecutive failing rounds — diagnostic-first feedback sent" });
    }
    const isRepeat = !!(sig && sig === this.lastSig && allFailed);
    this.lastWasRepeat = isRepeat;
    if (isRepeat) this.repeatFails++;
    else this.repeatFails = 0;
    this.lastSig = sig;
    if (this.repeatFails >= 4) {
      events.push({ type: "warn", text: "⚠ identical failing step repeated 4× — stopped." });
      return { stop: true, events, repeat: true };
    }
    if (this.repeatFails >= 2) {
      events.push({ type: "inject", text: REPEAT_FEEDBACK });
      events.push({ type: "warn", text: "⚠ same failing step repeated — strategy-change feedback sent" });
    }
    return { stop: false, events, repeat: this.lastWasRepeat };
  }
}

/* ── A1-2 — ChurnBreaker (extracted VERBATIM from run()) ────────────────
 * EDIT-CHURN circuit breaker: N consecutive rounds editing the SAME file
 * with every run failing and no passing bash in between = blind fixing.
 * 3 hits → CHURN_PAUSE protocol note (once per file); 6 hits → strategy
 * redirect (supervisor mode: inject + continue) or an honest stop. */
export interface ChurnVerdict {
  /** file whose edit rounds just hit the 3× pause (push CHURN_PAUSE once) */
  pauseNoteFile: string | null;
  /** file whose edit rounds hit 6× (run() chooses: supervisor → inject +
   *  continue; otherwise → honest stop). The ui warn is mode-dependent —
   *  run() emits the right sentence per branch. */
  redirectFile: string | null;
  /** SESSION RCA 06/11: the ImportError hopped across 8 files, defeating the
   *  same-file tracker entirely. anyStreak counts edit rounds WITHOUT a
   *  passing verification REGARDLESS of file; 5 → cross-file redirect. */
  crossFileRedirect: boolean;
  events: GuardEvent[];
}

const NO_CHURN: ChurnVerdict = { pauseNoteFile: null, redirectFile: null, crossFileRedirect: false, events: [] };

export class ChurnBreaker {
  private file = "";
  private streak = 0;
  private anyStreak = 0;
  private warned = new Set<string>();

  reset(): void {
    this.file = "";
    this.streak = 0;
    this.anyStreak = 0;
  }

  get target(): string {
    return this.file;
  }

  get count(): number {
    return this.streak;
  }

  /** Cross-file edit-churn rounds (no passing verification) so far. */
  get anyCount(): number {
    return this.anyStreak;
  }

  /** Transition for ONE finished round. */
  observe(bashSucceeded: boolean, touched: string[], isChurnRound: boolean): ChurnVerdict {
    if (bashSucceeded) {
      this.reset();
      return { ...NO_CHURN };
    }
    if (touched.length > 0 && isChurnRound) {
      const sameTarget = touched.every((t) => t === this.file) && this.file !== "";
      this.file = touched.every((t) => t === touched[0]) ? touched[0] : "";
      this.streak = sameTarget ? this.streak + 1 : 1;
      this.anyStreak++;
    }
    // clean rounds (reads between edits) HOLD the cross-file counter — only a
    // passing bash resets it (an unverified read does not undo churn).
    if (this.anyStreak >= 5) {
      this.anyStreak = 0;
      return { ...NO_CHURN, crossFileRedirect: true };
    }
    if (this.streak >= 6) {
      const file = this.file;
      this.streak = 0;
      return { ...NO_CHURN, redirectFile: file };
    }
    if (this.streak >= 3 && this.file && !this.warned.has(this.file)) {
      this.warned.add(this.file);
      return { ...NO_CHURN, pauseNoteFile: this.file };
    }
    return { ...NO_CHURN };
  }
}

/** CROSS-FILE CHURN feedback: the failure is hopping between files with no
 *  verification in between — the same whack-a-mole that cost 8 straight
 *  rounds on one ImportError chain (session 06/11). */
export const CROSS_FILE_CHURN_FEEDBACK =
  "PAUSE: you have spent 5+ rounds writing/editing files with NO passing verification in between — and the failure is now hopping BETWEEN files. " +
  "Writes 'succeeding' is not progress. Run ONE decisive diagnostic NOW with bash (python -m compileall -q <src_dirs>, or the ONE failing test file: python -m pytest tests/test_x.py -x -q), " +
  "read its FULL output, and fix the ROOT cause it names. Then re-verify before any further edit.\n" +
  "SCOPE (item 4): verify the REQUESTED property ONLY. A failure that existed BEFORE your change (e.g. EOFError from an interactive input() run without stdin) is REPORTED in your summary as a pre-existing failure — do NOT fix it and do NOT alter the user's requested code (removing an input() line to make a run 'clean' is a scope violation).";

/* ── A1-4 — DupStreakGuard (extracted VERBATIM from run()) ──────────────
 * Consecutive messages whose identical calls were BLOCKED (5 → stop). The
 * feedback FLAVOR depends on why the repeat was churned: a call that
 * already SUCCEEDED this turn gets the success-variant, otherwise the
 * fail-variant. run() owns the constants; the guard owns the streak. */
export interface DupStreakVerdict {
  /** end the turn (5 consecutive duplicate-call messages) */
  stop: boolean;
  /** which feedback flavor to inject this round (null → not a dup round) */
  flavor: "success" | "fail" | null;
}

export class DupStreakGuard {
  private streak = 0;

  reset(): void {
    this.streak = 0;
  }

  get count(): number {
    return this.streak;
  }

  /** Transition for one assistant message. `alreadySucceeded`: any blocked
   *  call in the message already ran successfully earlier this turn. */
  observe(alreadySucceeded: boolean): DupStreakVerdict {
    this.streak++;
    if (this.streak >= 5) return { stop: true, flavor: alreadySucceeded ? "success" : "fail" };
    return { stop: false, flavor: alreadySucceeded ? "success" : "fail" };
  }

  /** A non-duplicate message resets the streak. */
  clear(): void {
    this.streak = 0;
  }
}

/* ── A1-5 — MalformedGuard (extracted VERBATIM from run()) ──────────────
 * TWO malformed sites SHARE one consecutive-streak cap (live: junk rounds
 * alternating with valid ones defeated streak caps — hence the separate
 * turn-total cap of 6):
 * - tel-dump path: a tool attempt leaked into the reasoning channel that
 *   cannot be lifted → quote the leaked shape back (sample-less nudges
 *   produced 3 blind bounces live).
 * - broken-block path: botched <mtool> syntax / rejected blocks → quote the
 *   model's own bytes; the IDENTICAL body 2+ rounds in a row gets the
 *   structural feedback (generic "rewrite it" changed nothing live).
 * run() performs history surgery, cloud rescue, and the honest outcome. */
const MALFORMED_FEEDBACK =
  "ERROR: your last output was NOT a valid tool call (malformed protocol).\n" +
  "Rewrite it now in EXACTLY this format, nothing else:\n" +
  "<mtool>\n" +
  '{"name":"tool_name","args":{"param":"value"}}\n' +
  "</mtool>\n" +
  "One block per reply, valid JSON on one line, closed with </mtool>. Do not invent other tag names.";

const malformedFeedbackWith = (sample: string): string =>
  MALFORMED_FEEDBACK +
  "\n\nWHAT YOU ACTUALLY SENT (broken — do NOT repeat it):\n" +
  sample.slice(0, 300);

export const STRUCTURAL_EDIT_FEEDBACK =
  "ERROR: this is the SECOND time you sent the IDENTICAL malformed tool call. Repeating the same bytes can never parse. Fix the STRUCTURE:\n" +
  '1. Every key must live INSIDE the args braces: {"name":"edit","args":{"path":"file.py","oldString":"...","newString":"..."}} — a key written after a closing brace (like ...},"path":"file.py"}) is INVALID.\n' +
  '2. Close each JSON string with a PLAIN " — never an escaped closer. Inside text, a literal quote is written with ONE backslash (\") only, never \\\".\n' +
  "3. Send ONE SMALL call (under ~1500 characters of JSON — the engine-wide ceiling). Giant blocks are where your escaping breaks. Edit the file in several small steps instead.";

export interface MalformedVerdict {
  /** end the turn (total cap 6, or streak exhausted and rescue declined) */
  stop: boolean;
  /** ui warn for the stop (or null) */
  stopWarn: string | null;
  /** protocol feedback text to push (generic-with-sample path) */
  inject: string | null;
  /** push STRUCTURAL_EDIT_FEEDBACK instead of inject (identical body ≥2) */
  structural: boolean;
  /** assistant message to store (harmony junk store, deduped by first 80) */
  storeJunk: string | null;
  /** ui warn (or null) */
  warn: string | null;
  /** streak exhausted → run() tries cloud rescue; on success rescueRecovered() */
  rescueRequested: boolean;
}

const NO_MALFORMED: MalformedVerdict = {
  stop: false, stopWarn: null, inject: null, structural: false, storeJunk: null, warn: null, rescueRequested: false,
};

export class MalformedGuard {
  private streak = 0;
  private total = 0;
  private brokenSigStreak = 0;
  private lastBrokenSig = "";
  private lastJunkStored = "";
  private telDumpWarns = 0;
  private genericWarns = 0;

  /** A valid-protocol round resets the consecutive streak and the identical-
   *  body tracker (the turn-total cap NEVER resets — junk✓→junk→junk→✓…). */
  noteValid(): void {
    this.streak = 0;
    this.brokenSigStreak = 0;
  }

  /** Cloud rescue succeeded → a fresh streak for the post-rescue rounds. */
  rescueRecovered(): void {
    this.streak = 0;
  }

  /** Site 1 — unparsable tool attempt inside the reasoning channel. */
  observeTelDump(reasoningText: string): MalformedVerdict {
    if (this.streak < 3) {
      this.streak++;
      const excerpt = reasoningText.replace(/\s+/g, " ").trim().slice(0, 300);
      const warn =
        this.telDumpWarns < 2
          ? ((this.telDumpWarns++,
            "⚠ unparsable tool attempt in the reasoning channel — protocol feedback sent. Excerpt: " +
            JSON.stringify(reasoningText.replace(/\s+/g, " ").trim().slice(0, 140))))
          : null;
      return { ...NO_MALFORMED, inject: malformedFeedbackWith(excerpt), warn };
    }
    return { ...NO_MALFORMED, rescueRequested: true };
  }

  /** Site 2 — botched <mtool> syntax / rejected blocks this round. */
  observeBroken(failedBlocks: string[], text: string, harmonyFamily: boolean): MalformedVerdict {
    this.total++;
    if (this.total >= 6) {
      return {
        ...NO_MALFORMED,
        stop: true,
        stopWarn: "⚠ protocol broken 6× this task — stopped. Rephrase or split the task.",
      };
    }
    // SAME junk body repeated 2+ rounds in a row → structural feedback
    const brokenSig = (failedBlocks.length > 0
      ? failedBlocks.map((b) => b.replace(/\s+/g, "")).join("|")
      : text.replace(/\s+/g, "")).slice(0, 400);
    this.brokenSigStreak = brokenSig && brokenSig === this.lastBrokenSig ? this.brokenSigStreak + 1 : 0;
    this.lastBrokenSig = brokenSig;
    const rawBroken = (failedBlocks.length ? failedBlocks.join("\n") : text).trim();
    const junkSample = rawBroken.replace(/\s+/g, " ").slice(0, 300);
    // LIVE 11/11 (mario session RCA) + Deep RCA 22/11 (webpage-canagent):
    // a LARGE write/edit in ONE <mtool> call either hits maxTokens or breaks
    // its own JSON escaping. Check rawBroken.length (NOT the 300-char clipped
    // junkSample, which made `length > 900` dead code!) and teach clean
    // multi-file / chunked-append splitting immediately.
    const bigWriteIntent =
      /"name"\s*:\s*"(write|edit)"/.test(rawBroken) && rawBroken.length > 900;
    if (bigWriteIntent) {
      const pathMatch = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(rawBroken);
      const target = pathMatch ? pathMatch[1] : "the target file";
      const sizeKb = Math.round(rawBroken.length / 100) / 10;
      let storeJunkBig: string | null = null;
      if (harmonyFamily && junkSample.slice(0, 80) !== this.lastJunkStored) {
        this.lastJunkStored = junkSample.slice(0, 80);
        storeJunkBig = junkSample;
      }
      this.streak++;
      return {
        ...NO_MALFORMED,
        inject:
          `ERROR: your ${sizeKb}k-char write/edit for "${target}" was TOO LARGE for a single tool call (it broke or hit the output token limit).\n` +
          `DO NOT retry one giant file or wrap a giant file inside a generator script. SPLIT IT NOW:\n` +
          `1) For web/multi-part projects, create SEPARATE focused files (e.g. styles.css, app.js, index.html) instead of one monolithic file.\n` +
          `2) For any single file > ~100 lines, write ONLY the first ~80-100 lines with write, then append the next ~80-100 lines using write with "append": true: {"name":"write","args":{"path":"${target.slice(0, 120)}","content":"...next chunk...","append":true}}.\n` +
          `3) Keep EVERY single tool call under ~3,500 characters (~100 lines) so it ALWAYS completes cleanly.`,
        warn: `⚠ large write (${sizeKb}k chars) broke/truncated — split-into-chunks feedback sent`,
        storeJunk: storeJunkBig,
      };
    }
    let storeJunk: string | null = null;
    if (harmonyFamily && junkSample && junkSample.slice(0, 80) !== this.lastJunkStored) {
      this.lastJunkStored = junkSample.slice(0, 80);
      storeJunk = junkSample;
    }
    if (this.streak < 3) {
      this.streak++;
      if (this.brokenSigStreak >= 2) {
        return {
          ...NO_MALFORMED,
          structural: true,
          warn: "⚠ identical broken body repeated " + (this.brokenSigStreak + 1) + "× — structural feedback sent",
        };
      }
      const warn =
        this.genericWarns < 2
          ? ((this.genericWarns++, "⚠ malformed tool call — feedback sent quoting its own bytes"))
          : null;
      return { ...NO_MALFORMED, inject: malformedFeedbackWith(junkSample), warn, storeJunk };
    }
    return { ...NO_MALFORMED, rescueRequested: true };
  }
}

/* ── A1-6 — RefusalChallengeGuard (extracted VERBATIM from run()) ───────
 * Anti-fabrication / anti-give-up challenge budget: challenge #1 = authority
 * + chunking law, #2 = fresh-start micro-step (walk). Budgets: 2 completion
 * challenges, 4 total per turn. Re-armed on GENUINE progress (a tool round
 * succeeded) while the total cap still bounds pathological loops. run()
 * performs the history pop ("UNSEE THE REFUSAL") and message composition. */
export const COMPLETION_CLAIM_RE =
  /(fully functional|now contains|task (is )?(complete[d]?|done|finished)|everything works|all tests pass|working as expected|(file|files) (has|have) been (added|created|written)|تم إنشاء|تم اضافة|تمت إضافة|اكتملت المهمة|تم اكتمال|المهمة اكتملت|كل الشغل خلص|شغال تمام|بالكامل وبدون أخطاء|تم إصلاح|تم التصليح|تم اصلاح|الاختبار نجح|الاختبارات نجحت|كل الاختبارات (نجحت|نجح))/i;

export const CHAT_ONLY_RE =
  /(اكتبه\s*هنا|اكتبها\s*هنا|اكتبه\s*لي\s*هنا|في\s*الشات|فى\s*الشات|بدون\s*(إنشاء|انشاء)?\s*(أي\s*)?ملف|لا\s*تنش[ئي]\s*ملف|متعملش\s*ملف|فقط\s*اكتب|just\s*answer|answer\s*(it\s*)?here|write\s*(it|them)?\s*here|here\s*in\s*(the\s*)?chat|don'?t\s*create\s*(any\s*)?files?|without\s*creating\s*files?|no\s*files?\s*(please|needed)|only\s*reply)/i;

export const GIVE_UP_RE =
  /(i'?m sorry,? but i can'?t|i can'?t help with that|cannot finish|can'?t finish|unable to (finish|complete|help|continue)|cannot continue|can'?t continue|(due to|out of) time|this is too long|too long to|giving up|won'?t be able to (finish|complete|continue)|beyond the scope|scope of a (single )?response|too (large|much|big) (amount|of code)|can help you (outline|guide|provide)|provide snippets|guide you (through|step by step)|let me know how you'?d like to proceed|لا يمكنني (اكمال|اتمام|تنفيذ|المساعدة|متابعة)|لا استطيع (اكمال|اتمام|تنفيذ|المساعدة|متابعة)|عذرا لا يمكنني|عفوا لا يمكنني|لا اكمل|لن اكمل|خارج نطاق|اكبر من ان|اكبر من أن)/i;

export interface ChallengeDecision {
  stop: boolean;
  kind: "continue" | "micro-step" | null;
  /** pop the refusal assistant message from history (UNSEE THE REFUSAL) */
  unsee: boolean;
  warn: string | null;
}

export class RefusalChallengeGuard {
  private completion = 0;
  private total = 0;

  /** GENUINE progress re-arms the completion budget (live 30/10: a
   *  micro-step walk SUCCEEDED but the budget stayed 2/2 → one late refusal
   *  killed a nearly-done task). The hard total cap still bounds loops. */
  noteProgress(): void {
    if (this.completion > 0 && this.total < 4) this.completion = 0;
  }

  /** Pure predicate — VERBATIM from run(). Inputs are gathered by run().
   *  `verified`: a verification-class command PASSED this turn (live 10/11
   *  session RCA: a green-verified completion claim was still challenged
   *  whenever a stale failure state made activeFailure true — the model had
   *  nothing left to do, so it re-reported, was re-challenged, explained,
   *  was advisory-redirected… a 5-report ping-pong the user had to stop.
 *  A completion claim backed by a PASSING verification is believed and the
 *  turn ends honestly; the GIVE-UP branch IS also exempted when the user's
 *  last message was a QUESTION (deep dive 2026-11-15: GIVE_UP_RE matches
 *  benign advisory phrasing — "can help you outline…", "let me know how
 *  you'd like to proceed" — and challenge-looping a legitimate answer to a
 *  user question into a fake refusal was a false-refusal, not a catch). */
  shouldChallenge(input: {
    matchText: string;
    text: string;
    emptyNudges: number;
    turnToolCalls: number;
    lastRoundHadError: boolean;
    hadPriorFailure: boolean;
    pendingVerification: boolean;
    verifiedExecutionSuccess: boolean;
    taskNextStep: string | null;
    hasTaskState: boolean;
    lastUserText: string;
  }): boolean {
    const { matchText, text, emptyNudges, turnToolCalls, lastRoundHadError, hadPriorFailure, pendingVerification, verifiedExecutionSuccess, taskNextStep, hasTaskState, lastUserText } = input;
    const claimLikeText =
      COMPLETION_CLAIM_RE.test(matchText) ||
      GIVE_UP_RE.test(matchText) ||
      (emptyNudges > 0 && text.replace(/\s+/g, " ").length < 300);
    const askedQuestion = /[?\u061F]\s*$/.test(lastUserText);
    const activeFailure = lastRoundHadError || (hadPriorFailure && !pendingVerification);
    const zeroToolCodeDump = turnToolCalls === 0 && /```/.test(matchText);
    const chatOnly = CHAT_ONLY_RE.test(lastUserText);
    const workspaceTask = turnToolCalls > 0 || hasTaskState;
    const uncompletedTaskState =
      Boolean(taskNextStep) &&
      /(?:implement|fix|add|build|create|todo|wire|endpoint|test|connect|update|complete|verify)/i.test(
        taskNextStep || "",
      );
    if (verifiedExecutionSuccess && !GIVE_UP_RE.test(matchText)) return false; // green-verified: believe the claim
    return (
      (GIVE_UP_RE.test(matchText) && workspaceTask && !chatOnly && !askedQuestion) ||
      ((turnToolCalls === 0 || activeFailure || uncompletedTaskState) && claimLikeText && !askedQuestion && !chatOnly) ||
      (workspaceTask && zeroToolCodeDump && !askedQuestion && !chatOnly)
    );
  }

  /** Budget transition once run() decided to challenge. */
  beginChallenge(): ChallengeDecision {
    if (this.completion >= 2 || this.total >= 4) {
      return { stop: true, kind: null, unsee: false, warn: "⚠ model kept refusing after repeated re-engagement — stopped. Split the task or rephrase it." };
    }
    this.completion++;
    this.total++;
    const kind: "continue" | "micro-step" = this.completion === 1 ? "continue" : "micro-step";
    return {
      stop: false,
      kind,
      unsee: true,
      warn: "⚠ unverified give-up/claim — " + (this.completion === 1 ? "continue challenge sent (1/2)" : "fresh-start micro-step sent (2/2)"),
    };
  }
}

/* ── EchoBreaker (live 07/11 booking session) ───────────────────────────
 * CROSS-ROUND echo loop: a plain-text (no tool call) round that arrives
 * VERBATIM-identical to the previous redirected plain-text round. The
 * in-stream detectors (hasStreamRepetitionLoop / hasContentRepetitionLoop)
 * only see ONE stream — they are blind to a model that re-emits the same
 * diagnosis each FRESH round. Each identical round is a full wasted round
 * (tokens + latency) and the redirect notice itself anchors the loop (the
 * model re-answers the notice with the same text). After ONE redirect,
 * an identical echo ends the turn honestly instead of paying for a second,
 * third, … identical round. */
export interface EchoVerdict {
  echo: boolean;
}

export class EchoBreaker {
  private lastRedirected = "";

  reset(): void {
    this.lastRedirected = "";
  }

  /** Normalize a reply for comparison: fence DELIMITER lines stripped (the
   *  echo may re-wrap the same prose differently — the prose itself must
   *  survive), whitespace collapsed, Arabic diacritics removed. Empty/short
   *  replies never count — trivial echoes ("ok", "تمام") are not loops. */
  static normalize(text: string): string {
    return (text || "")
      .replace(/^[ \t]*```[^\n]*$/gm, " ")
      .replace(/[\u064B-\u065F\u0670]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Remember this plain-text reply as the one a redirect was just sent for. */
  note(text: string): void {
    const n = EchoBreaker.normalize(text);
    if (n.length >= 40) this.lastRedirected = n;
  }

  /** Is this plain-text round a verbatim echo of the last redirected one? */
  isEcho(text: string): EchoVerdict {
    const n = EchoBreaker.normalize(text);
    if (!this.lastRedirected || n.length < 40) return { echo: false };
    return { echo: n === this.lastRedirected };
  }
}

/* ── A1-7 — AdvisoryGuard (extracted VERBATIM from run()) ───────────────
 * ADVISORY MODE interceptor: during an active failure the model starts
 * EXPLAINING the fix in plain text instead of executing it. Redirect to a
 * real edit/write + verification, ≤2 times, then end honestly unverified
 * (the fix was NEVER applied). run() owns the message composition and the
 * outcome; the guard owns the budget. */
export interface AdvisoryVerdict {
  stop: boolean;
  /** 1-based redirect number for the ui warn (0 on stop) */
  redirectN: number;
}

export class AdvisoryGuard {
  private redirects = 0;

  reset(): void {
    this.redirects = 0;
  }

  /** GENUINE progress (a tool round actually executed) re-arms the budget. */
  noteProgress(): void {
    this.redirects = 0;
  }

  observe(): AdvisoryVerdict {
    if (this.redirects >= 2) return { stop: true, redirectN: 0 };
    this.redirects++;
    return { stop: false, redirectN: this.redirects };
  }
}

/* ── STRUCTURED REFLECTION (production policy, ADR-003 gap #2 — 2026-11-14) ─
 * بعد 3 فشل متتالي في التعديل (churn verdict) تُسلَّم البوابة: الموديل ممنوع
 * من write/edit حتى يودع تحليلاً مُهيكلاً بنص يبدأ بـ REFLECTION: ويغطي
 * الفرض + السبب الجذري + الخطة (الصياغة العربية مقبولة). القراءات وتشخيصات
 * bash تبقى مفتوحة عشان التحليل يتأصل في مخرجات حقيقية. ── */
export const REFLECTION_REQUIRED =
  "REFLECTION GATE (FILE NOT MODIFIED — CALL NOT EXECUTED): your next write/edit is BLOCKED until you reply FIRST with a plain-text structured analysis — one message starting with \"REFLECTION:\" covering ALL three:\n" +
  "1. HYPOTHESIS: what you have tried so far and why each attempt failed.\n" +
  "2. ROOT CAUSE: the most likely actual reason behind these failures.\n" +
  "3. PLAN: the concrete alternative you will apply in your next edit.\n" +
  "Reads and bash diagnostics stay allowed — ground the analysis in their real output. Your file was NOT modified.";

export function isReflectionDeposit(text: string): boolean {
  if (!/REFLECTION/i.test(text)) return false;
  return (
    /(hypothesis|فرض)/i.test(text) &&
    /(root[ -]?cause|سبب)/i.test(text) &&
    /(plan|خطة)/i.test(text)
  );
}

/* ── READ-SPIRAL GUARD (SWE-bench 50-case baseline RCA, 2026-11-25) ───────
 * Live data across 50 authentic SWE-bench Verified cases showed failing runs
 * averaged 32.6 read-only calls vs 16.1 on passing runs (including 60–80 call
 * read/grep spirals that ended with 0 edits or timed out after a passing fix).
 * Non-blocking advisory guard with two independent triggers:
 *  1) Pre-action discovery spiral: >=12 consecutive pure-discovery rounds OR
 *     >=15 cumulative grep calls without any edit/write/bash/test action.
 *     Explicitly neutral for read-only/audit tasks ("if read-only, summarize
 *     and finish now"). Re-arms every 8 rounds, capped at 2 nudges per streak.
 *  2) Post-green over-reading: after a green verification with no further code
 *     edits, >=6 consecutive pure-discovery rounds nudges the model to stop
 *     exploring and deliver its concise final summary (one-shot per green). */
export const DISCOVERY_TOOLS = new Set([
  "read",
  "grep",
  "glob",
  "list",
  "walk",
  "ast_read",
  "find_symbol",
  "find_references",
  "diagnostics",
]);

export interface ReadSpiralVerdict {
  inject: string | null;
  warn: string | null;
  reason: "discovery-spiral" | "post-green" | null;
}

const NO_SPIRAL: ReadSpiralVerdict = { inject: null, warn: null, reason: null };

export const DISCOVERY_SPIRAL_FEEDBACK =
  "[system harness notice: automated guard, NOT user text] [discovery spiral] " +
  "You have spent many consecutive rounds only searching/reading without editing or running a test/command. " +
  "If this task requires a code change or bug fix: stop repeating searches, read the full target function/class in ONE call (limit: 150-250 lines instead of small slices), apply your minimal fix or run a focused reproduction now, then verify with the project's native test runner (`run_tests` or the repo test runner). " +
  "If the user only asked a read-only question or audit: you already have enough context — summarize your findings and finish now.";

export const PLAN_MODE_DISCOVERY_SPIRAL_FEEDBACK =
  "[system harness notice: automated guard, NOT user text] [discovery spiral] " +
  "You are in PLAN MODE (read-only) and have already spent many consecutive rounds reading/searching. " +
  "Stop re-reading files — you have enough context now. Update the `plan` tool if needed and present your clear, structured implementation plan to the user now.";

export const POST_GREEN_DISCOVERY_FEEDBACK =
  "[system harness notice: automated guard, NOT user text] [post-verification check] " +
  "Your changes already passed verification earlier and you have spent 6+ additional rounds only reading files. " +
  "If all requested requirements are verified done, stop reading and present your concise final summary now; otherwise apply the remaining change directly.";

export class ReadSpiralGuard {
  private discoveryRounds = 0;
  private grepStreak = 0;
  private nudgesInStreak = 0;
  private lastNudgeAtRound = -999;
  private greenVerified = false;
  private postGreenDiscovery = 0;
  private postGreenNudged = false;

  reset(): void {
    this.discoveryRounds = 0;
    this.grepStreak = 0;
    this.nudgesInStreak = 0;
    this.lastNudgeAtRound = -999;
    this.greenVerified = false;
    this.postGreenDiscovery = 0;
    this.postGreenNudged = false;
  }

  get discoveryCount(): number {
    return this.discoveryRounds;
  }

  get grepCount(): number {
    return this.grepStreak;
  }

  /** Transition for ONE finished tool round. Non-blocking advisory only. */
  observe(input: {
    toolNames: string[];
    touchedCode: boolean;
    verifiedGreen: boolean;
    verifiedFailed?: boolean;
    inPlanMode?: boolean;
  }): ReadSpiralVerdict {
    const { toolNames, touchedCode, verifiedGreen, verifiedFailed, inPlanMode } = input;
    if (toolNames.length === 0) return { ...NO_SPIRAL };

    // Wave 3 (P1-2): `plan` is an in-memory scratchpad tool — it is neither code
    // execution nor an edit, so calling `plan` alone or alongside reads must NOT
    // reset an active discovery spiral or post-green read counter.
    const nonPlanTools = toolNames.filter((n) => n !== "plan");
    if (nonPlanTools.length === 0) {
      return { ...NO_SPIRAL };
    }

    const isDiscoveryOnly = nonPlanTools.every((n) => DISCOVERY_TOOLS.has(n));
    const grepCalls = nonPlanTools.filter((n) => n === "grep").length;

    if (verifiedGreen && !verifiedFailed) {
      this.greenVerified = true;
      this.postGreenDiscovery = 0;
      this.postGreenNudged = false;
    } else if (touchedCode || verifiedFailed) {
      this.greenVerified = false;
      this.postGreenDiscovery = 0;
      this.postGreenNudged = false;
    }

    if (!isDiscoveryOnly) {
      this.discoveryRounds = 0;
      this.grepStreak = 0;
      this.nudgesInStreak = 0;
      this.lastNudgeAtRound = -999;
      if (!verifiedGreen) this.postGreenDiscovery = 0;
      return { ...NO_SPIRAL };
    }

    // Pure discovery-only round
    this.discoveryRounds++;
    this.grepStreak += grepCalls;

    if (this.greenVerified && !this.postGreenNudged) {
      this.postGreenDiscovery++;
      if (this.postGreenDiscovery >= 6) {
        this.postGreenNudged = true;
        return {
          inject: POST_GREEN_DISCOVERY_FEEDBACK,
          warn: "⚠ [read spiral] 6+ read-only rounds after green verification — finish nudge sent",
          reason: "post-green",
        };
      }
    }

    const discoveryThreshold = inPlanMode ? 8 : 12;
    const hitThreshold = this.discoveryRounds >= discoveryThreshold || this.grepStreak >= 15;
    const spaced = this.discoveryRounds - this.lastNudgeAtRound >= (inPlanMode ? 6 : 8);
    if (hitThreshold && spaced && this.nudgesInStreak < 2) {
      this.nudgesInStreak++;
      this.lastNudgeAtRound = this.discoveryRounds;
      return {
        inject: inPlanMode ? PLAN_MODE_DISCOVERY_SPIRAL_FEEDBACK : DISCOVERY_SPIRAL_FEEDBACK,
        warn: `⚠ [read spiral] ${this.discoveryRounds} discovery rounds (${this.grepStreak} grep)${inPlanMode ? " in Plan Mode — present-plan nudge sent" : " without action — focus nudge sent"}`,
        reason: "discovery-spiral",
      };
    }

    return { ...NO_SPIRAL };
  }
}
