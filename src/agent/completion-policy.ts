/**
 * Unified Completion & Verification Policy — single source of truth for
 * verification command classification, UI file protection, Reviewer verdict
 * evaluation, and write-lock / completion gate decisions (Phase 3).
 *
 * Eliminates duplicated helper closures across `agent.ts` and gives direct
 * unit-test coverage for every completion & verification rule.
 */
import type { ParsedToolCall } from "./toolparse";
import { VERIFICATION_CMD_RE, verificationOutputOk } from "./evidence";
import { hasExplicitReviewerVerdict } from "./subagent";
import type { DetectedUiApp } from "./ui-verify-gate";
import type { TurnVerificationState } from "./verification-state";
import { normPath } from "./workspace-map";

/** True when a tool output is a redundancy block on an ALREADY-SUCCEEDED call
 *  (never treated as a test failure, never clears verifiedFiles). */
export function isDupAlreadySucceededOutput(output?: string): boolean {
  return Boolean(output && /already ran successfully \d+ times earlier/i.test(output));
}

/** True when a tool call is a verification-class runner (`run_tests` or
 *  verification bash command). Single canonical predicate shared across the loop. */
export function isVerifyToolCall(call: ParsedToolCall): boolean {
  return (
    call.name === "run_tests" ||
    (call.name === "bash" && typeof call.args.command === "string" && VERIFICATION_CMD_RE.test(call.args.command))
  );
}

/** True when a verification command is syntax-only (`py_compile` / `node -c`)
 *  while Tier-2 live UI E2E verification is still pending. */
export function isUiSyntaxOnlyVerify(call: ParsedToolCall, uiE2EPending: boolean): boolean {
  return (
    uiE2EPending &&
    call.name === "bash" &&
    typeof call.args.command === "string" &&
    /\b(?:py_compile|node\s+(?:-c|--check))\b/i.test(call.args.command)
  );
}

/** True when a file must remain unlocked / unpromoted while Tier-2 live UI E2E
 *  verification is still pending (covers the detected UI entry file AND all
 *  web-ui application source/asset files). */
export function isUiProtectedFile(
  rel: string,
  detectedUi: DetectedUiApp,
  uiE2EPending: boolean,
  isTestFileKey: (key: string) => boolean,
  isScriptFileKey: (key: string) => boolean,
): boolean {
  if (!uiE2EPending || !rel) return false;
  const uiEntryKey = detectedUi.entryFile ? detectedUi.entryFile.toLowerCase() : "";
  if (uiEntryKey && (rel === uiEntryKey || rel.endsWith("/" + uiEntryKey))) return true;
  if (detectedUi.surface === "web-ui" && !isTestFileKey(rel) && !isScriptFileKey(rel)) {
    return /\.(?:html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte)$/i.test(rel);
  }
  return false;
}

/** True when a write/edit tool output was blocked by a harness gate rather than
 *  applying a real disk mutation. */
export function isBlockedMutationOutput(output: string | undefined): boolean {
  return Boolean(
    output &&
      (output.includes("PLAN MODE (read-only):") ||
        output.includes("PLAN REQUIRED (call blocked):") ||
        output.includes("REFLECTION GATE:") ||
        output.includes("was CUT OFF mid-string by the output token ceiling")),
  );
}

/** True when a tool call performs live UI/DOM/log inspection (used to allow one
 *  bounded post-observation refinement cycle after green unit tests). */
export function isLiveUiObservationCall(call: ParsedToolCall): boolean {
  return (
    call.name === "computer_tree" ||
    call.name === "computer_screenshot" ||
    call.name === "browser_snapshot" ||
    call.name === "browser_screenshot" ||
    (call.name === "computer_window" && call.args.action === "log")
  );
}

/** True when a Reviewer subagent output flags genuine un-retracted issues. */
export function hasReviewerIssuesFound(output: string): boolean {
  for (const m of output.matchAll(/\bissues?\s+found\b/gi)) {
    const prefix = output.slice(Math.max(0, (m.index ?? 0) - 28), m.index ?? 0);
    if (/\b(?:no|zero|0|without)(?:\s+(?:other|further|new|real|major|critical|blocking))?\s*$/i.test(prefix)) {
      continue;
    }
    const tail = output.slice((m.index ?? 0) + m[0].length);
    const retractedToPass =
      /(?:^|\n|\.\s+)(?:final\s+verdict\s*:\s*)?PASS\b(?:\s*[:.!—-]|$)/i.test(tail) ||
      /\bverdict\s*:\s*PASS\b/i.test(tail) ||
      /\bno\s+(?:actual|real|blocking|remaining|genuine)\s+(?:bugs?|issues?|defects?|problems?)\b/i.test(tail);
    if (retractedToPass) continue;
    return true;
  }
  return false;
}

/** Fail-closed check for incomplete/aborted/narration-only Reviewer responses. */
export function isReviewerIncomplete(output: string): boolean {
  return (
    /\bREVIEW\s+INCOMPLETE\b/i.test(output) ||
    /<tool_call\b|<function=[a-z_]|<mtool\b/i.test(output) ||
    /\[reviewer\s+(?:budget\s+exhausted|aborted)\]/i.test(output) ||
    !hasExplicitReviewerVerdict(output)
  );
}

export type ReviewRoundVerdict = "none" | "issues" | "incomplete" | "pass";

/** Classify all `review` tool results in a round into one authoritative verdict. */
export function classifyReviewRound(
  roundCalls: ParsedToolCall[],
  roundOutputs: string[],
): ReviewRoundVerdict {
  if (!roundCalls.some((c) => c.name === "review")) return "none";
  const flagged = roundCalls.some(
    (c, i) =>
      c.name === "review" &&
      typeof roundOutputs[i] === "string" &&
      hasReviewerIssuesFound(roundOutputs[i]),
  );
  if (flagged) return "issues";
  const incomplete = roundCalls.some(
    (c, i) =>
      c.name === "review" &&
      typeof roundOutputs[i] === "string" &&
      isReviewerIncomplete(roundOutputs[i]),
  );
  if (incomplete) return "incomplete";
  return "pass";
}

export interface PassedVerificationScope {
  executedPassKeys: Set<string>;
  ranFullRunner: boolean;
  ranBroadSuite: boolean;
  isNarrowSingleTest: boolean;
}

/** Collect passed test/script keys and suite breadth from a green round. */
export function collectPassedVerificationScope(
  roundCalls: ParsedToolCall[],
  roundOutputs: string[],
  helpers: {
    relPlanKey: (p: string) => string;
    extractCommandScriptKeys: (cmd: string) => string[];
    isTestFileKey: (key: string) => boolean;
  },
): PassedVerificationScope {
  const executedPassKeys = new Set<string>();
  let ranFullRunner = false;
  let ranBroadSuite = false;

  for (let i = 0; i < roundCalls.length; i++) {
    const c = roundCalls[i];
    const out = roundOutputs[i] ?? "";
    if (!verificationOutputOk(out)) continue;
    if (c.name === "run_tests") {
      if (typeof c.args.path === "string" && c.args.path.trim()) {
        executedPassKeys.add(helpers.relPlanKey(c.args.path));
      } else {
        ranFullRunner = true;
        ranBroadSuite = true;
      }
    } else if (c.name === "bash" && typeof c.args.command === "string") {
      const keys = helpers.extractCommandScriptKeys(c.args.command);
      for (const k of keys) executedPassKeys.add(k);
      const isNarrowFilter = /(?:::|\s-k\s)/.test(c.args.command);
      if (
        keys.length === 0 &&
        /\b(?:pytest|py\.test|unittest\s+discover|npm\s+(?:run\s+)?test|vitest|jest|mocha|go\s+test|cargo\s+test|compileall)\b/i.test(
          c.args.command,
        )
      ) {
        ranFullRunner = true;
        ranBroadSuite = true;
      } else if (
        !isNarrowFilter &&
        keys.length > 0 &&
        keys.every((k) => helpers.isTestFileKey(k))
      ) {
        ranBroadSuite = true;
      }
    }
  }

  const isNarrowSingleTest = roundCalls.some(
    (c) =>
      c.name === "bash" &&
      typeof c.args.command === "string" &&
      /(?:::|\s-k\s)/.test(c.args.command),
  );

  return { executedPassKeys, ranFullRunner, ranBroadSuite, isNarrowSingleTest };
}

export interface WriteGateDecision {
  action: "allow" | "locked" | "hard-stop";
  resultMessage?: string;
  toolErrorMessage?: string;
  warnMessage?: string;
}

/** Single entry point for phantom-polish write-lock evaluation. */
export function evaluateWriteGate(
  verification: TurnVerificationState,
  call: ParsedToolCall,
  isErrorOrUiPending: boolean,
): WriteGateDecision {
  if ((call.name !== "write" && call.name !== "edit") || typeof call.args.path !== "string") {
    return { action: "allow" };
  }
  const decision = verification.evaluateWriteLock(normPath(call.args.path), isErrorOrUiPending);
  if (decision === "hard-stop") {
    return {
      action: "hard-stop",
      resultMessage:
        "TASK COMPLETE (supervisor): the requested files were written and VERIFIED successfully. The turn is over — do not issue more tool calls.",
      toolErrorMessage: "task complete: turn ended by supervisor",
    };
  }
  if (decision === "locked") {
    return {
      action: "locked",
      resultMessage:
        `FILE LOCKED: ${call.args.path} was already written and VERIFIED successfully this turn (a verification command passed). ` +
        "There is NO active error to fix — rewriting it again is phantom work. The task is COMPLETE: " +
        "reply with your final summary NOW. Modifying it again is allowed ONLY after a NEW failing " +
        "command shows a real error you are fixing.",
      toolErrorMessage: "file locked: written + verified, task complete",
      warnMessage:
        "⚠ " + call.args.path + " already written and VERIFIED successfully this turn — rewrite blocked (phantom work), completion redirect sent",
    };
  }
  return { action: "allow" };
}
