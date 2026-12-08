/**
 * Main agent turn execution loop — context building, streaming model calls,
 * tool admission & dispatch coordination, thinking/completion policies, and
 * bounded recovery guards. Extracted from agent.ts in Phase 3.
 */
import path from "node:path";
import { saveConfigPartial, type Config } from "../config";
import { skillTrust, skillContentHash, skillAutoLoadDecision } from "../plugins/skills";
import { markVerdict } from "../snapledger";
import { OpenAIProvider, ProviderError, softOffToken, type ChatMessage, type NativeToolCall } from "../providers/openai";
import type { LLMProvider } from "../providers/factory";
import { getCwd } from "../runtime";
import { estimateMessagesTokens, estimateTokens } from "../tokens";
import { extractSpawnPorts } from "./teardown";
import {
  parseCanonicalPlanFiles,
  matchesPlanEntry,
  isTerminalDoneStatus,
} from "./taskplan";
import { buildRoundBase, estimateRoundTokens } from "./round-context";
import { checkMutatedFilesStaticHealth } from "../tools/diagnostics";
import { detectPython } from "../pythonenv";
import { UiVerificationGate, detectAppSurface, isTestOrHelperFile, type DetectedUiApp } from "./ui-verify-gate";
import { RoundGuards } from "./round-guards";
import { RoundScanner, batchHeldNote, type DeferredResult } from "./round-executor";
import { reconcileRoundOutcome, reconcileVerificationSuccess, type VerificationState } from "./verification-ledger";
import {
  VERIFICATION_CMD_RE,
  exitOk,
  verificationOutputOk,
  outputFailed,
  isNonFailureRefusal,
  roundHasFailureSig,
  currentRoundFailedSig,
  bashSucceededIn,
  classifyDegenerateFinal,
  DEGENERATE_FINAL_RE,
  thoughtToolSummary,
} from "./evidence";
import { AgentPhaseFSM, READY_TO_DELIVER_FEEDBACK } from "./phase-fsm";
import { runFreshContextDiagnosis } from "./fresh-diagnose";
import { rotateGoalAnchor, isResumePrompt, type GoalAnchorState } from "./goal-anchor";
import { extractTaskTokens, isChatOnlyTurn } from "./objective-guard";
import {
  HangGuard,
  MalformedGuard,
  RefusalChallengeGuard,
  AdvisoryGuard,
  EchoBreaker,
  STRUCTURAL_EDIT_FEEDBACK,
  CROSS_FILE_CHURN_FEEDBACK,
  PERSISTENT_FAILURE_FEEDBACK,
  CHAT_ONLY_RE,
  REFLECTION_REQUIRED,
  isReflectionDeposit,
  extractErrorFingerprint,
  extractPassedCount,
} from "./guards";
import {
  TOOL_BLOCK_RE,
  extractToolCalls,
  extractQwenDrift,
  callSignature,
  type ParsedToolCall,
} from "./toolparse";
import {
  extractHarmonyTel,
  extractGemmaTel,
  looksLikeMalformedToolCall,
  looksLikeDroppedActionIntent,
  isThrowawayScaffoldPath,
  stripTelNarration,
  collapseRepeatedBlocks,
  collapseDegenerateRepetition,
  MANDATORY_VERIFY_RE,
  EXEC_VERIFY_ACTION_RE,
  QUESTION_START_RE,
  TINY_ACK_RE,
} from "./tel-parser";
import {
  DUPLICATE_FEEDBACK,
  DUPLICATE_SUCCESS_FEEDBACK,
  CHURN_PAUSE,
  lastRealUserText,
  langTail,
  normPath,
  harnessNotice,
} from "./workspace-map";
import type { AgentUi, ToolDispatchHost } from "./tool-dispatch";
import type { ThinkingPolicy } from "./thinking-policy";
import {
  isDupAlreadySucceededOutput,
  isVerifyToolCall,
  isUiSyntaxOnlyVerify,
  isUiProtectedFile,
  isBlockedMutationOutput,
  classifyReviewRound,
  collectPassedVerificationScope,
  hasReviewerIssuesFound,
  isReviewerIncomplete,
} from "./completion-policy";
import { dualRolePlannerEnabled, dualRolePreDeliveryReviewEnabled } from "./roles";
import { createToolStreamTracker } from "./tool-stream-diff";

/** Typed host contract between Agent facade and runTurnLoop. */
export interface TurnLoopHost extends ToolDispatchHost {
  provider: LLMProvider;
  readonly harmonyModel: boolean;
  readonly gemmaFamily: boolean;
  readonly adaptiveOn: boolean;
  readonly goalAnchorV2: boolean;
  readonly thinkingPolicy: ThinkingPolicy;
  readonly uiGate: UiVerificationGate;
  readonly phaseFsm: AgentPhaseFSM;
  roundGuards: RoundGuards;
  hangGuard: HangGuard;
  goalAnchorState: GoalAnchorState;
  primaryObjective: string;
  deniedWorkspaceSkills: Set<string>;
  compactSummary: { sigChars: number; text: string } | null;
  compactPin: {
    pinAt: number;
    cutAt: number;
    ledgerText: string | null;
    prefix: ChatMessage[];
    prefixTokens: number;
  } | null;
  serverCtxTokens: number | null;
  ctxBudgetWarned: boolean;
  tokCorrection: number;
  lastEstTokens: number;
  lastGreenVerificationStep: number;
  w2Escalations: number;
  wmapDirty: boolean;
  rescueUsed: boolean;
  reviewerIssueOpen: boolean;
  phantomStop: boolean;

  // Methods provided by Agent facade
  ensurePlugins(): Promise<void>;
  ensureSysEnv(): Promise<unknown>;
  buildSystemPrompt(): string;
  toolSchemas(): object[];
  normalizeNativeCall(tc: NativeToolCall): Array<{ call: ParsedToolCall; native: NativeToolCall }>;
  tokenBudget(): number;
  fitToBudget(history: ChatMessage[], budget: number): Promise<ChatMessage[]>;
  taskStateAnchor(): string;
  getTaskState(): { objective: string; files: string; nextStep: string; openIssue: string } | null;
  probeGenerationCap(): void;
  lockCollapsed(): void;
  lockStalled(): void;
  tryCloudRescue(symptom: string): Promise<string | null>;
  extractCommandScriptKeys(cmd: string): string[];
  isScriptFileKey(key: string): boolean;
  markTaskTestFailure(roundOutputs: string[], roundCalls?: ParsedToolCall[]): void;
  isParallelReadOnly(call: ParsedToolCall): boolean;
  execParallelReadBatch(
    batch: Array<{ call: ParsedToolCall; native?: NativeToolCall }>,
    roundOutputs: string[],
    signal?: AbortSignal,
  ): Promise<void>;
  flushPendingSnapshot(): Promise<void>;
  recentFailureDigest(maxItems?: number): string[];
  runContractPlanner(task: string, signal?: AbortSignal): Promise<string | null>;
  runTeardown(): Promise<void>;
}

export async function runTurnLoop(
  host: TurnLoopHost,
  userText: string,
  signal?: AbortSignal,
  images?: string[],
): Promise<void> {
  host.turnOutcome = "completed"; // honest turn-end reporting (overridden below on stop paths)
  host.rescueUsed = false; // ROADMAP 2.4: max ONE cloud rescue per turn
  host.fullSuiteRuns = 0; // FULL-SUITE THROTTLE: per-turn counter (T4 economy)
  host.provider.resetOneShots?.(); // final-audit 4 P3: stale one-shot levers never cross turns
  // OBJECTIVE GUARD: per-turn state — tokens from the RAW user text (before
  // the soft-off token is appended) and a fresh event list. Flag OFF → both
  // stay empty (a literal no-op: no extraction, no events, no warns).
  if (host.objectiveGuardOn) {
    host.turnGuardTokens = extractTaskTokens(userText);
    host.turnGuardEvents = [];
    // CHAT_ONLY raw match alone is NOT enough — task scope rules ("لا تنشئ
    // ملفات جديدة") collide with it; an imperative task verb un-judges the
    // judge (isChatOnlyTurn). A trailing ? stays a chat question.
    host.turnGuardChat = isChatOnlyTurn(userText, CHAT_ONLY_RE.test(userText)) || /[?\u061F]\s*$/.test(userText);
  } else {
    host.turnGuardTokens = [];
    host.turnGuardEvents = [];
    host.turnGuardChat = false;
  }
  // PLUGIN SYSTEM: load MCP tools + skills once, before the first round —
  // the round loop rebuilds the system prompt every round, so round 1
  // already advertises them (best-effort; never blocks the turn).
  await host.ensurePlugins();
  // REASONING CONTROLLER — prompt-side OFF switch (table-driven: qwen →
  // /no_think today; future models = one table row in openai.ts)
  if ((host.cfg.reasoning?.level ?? host.cfg.reasoningEffort) === "off") {
    const tok = softOffToken(host.cfg.model);
    if (tok) userText += "\n" + tok;
  }
  if (host.goalAnchorV2) {
    // GOAL ANCHOR V2: every real user message ROTATES the current objective;
    // the previous one joins COMPLETED TASKS (multi-task sessions stop
    // steering back to task 1 under compaction).
    host.goalAnchorState = rotateGoalAnchor(host.goalAnchorState, userText, true, host.lastTurnCompleted);
    if (host.goalAnchorState.primary) host.primaryObjective = host.goalAnchorState.primary;
  } else if (
    !host.primaryObjective &&
    userText.trim().length > 20 &&
    !/^(?:continue|كمل|اكمل|أكمل|تابع)$/i.test(userText.trim())
  ) {
    host.primaryObjective = userText.trim().replace(/\s+/g, " ").slice(0, 240);
  }
  // VISION: image attachments ride the message object; the wire builder
  // sends them only on the LAST imaged message and later rounds degrade
  // to the bracket note (no megabyte re-uploads per round).
  const turnUserMsg: ChatMessage = {
    role: "user",
    content: userText + (images?.length ? `\n[attached image(s): ${images.length}]` : ""),
    ...(images?.length ? { images } : {}),
  };
  host.history.push(turnUserMsg);
  // SKILL AUTO-INJECTION (deep audit 2026-11-04 §6 — the strategic fix):
  // the E2E proved a mid-size local model NEVER calls the `skill` tool on
  // its own (0 calls in 42 rounds with the tool fully available). Match the
  // task against skill triggers ONCE per turn and inline the best skill's
  // body as a harness notice — mechanical, zero model cooperation needed.
  // The model can still load others explicitly via the `skill` tool.
  try {
    const skillContextHint = [host.taskState?.objective, host.goalAnchorState.primary].filter(Boolean).join(" | ");
    const matched = host.pluginHost.skills.matchForTask(userText, {
      cwd: getCwd(),
      contextHint: skillContextHint,
    });
    if (matched) {
      // F11: trust-level gate — workspace skills (model-writable project
      // content) ask ONCE per (name+hash) before their body is injected;
      // plugin/local skills are app-curated and flow as before. A denial
      // holds for the session (no per-round nagging).
      let decision: "inject" | "ask" | "skip" = "inject";
      let fileHash = "";
      if (skillTrust(matched) === "workspace") {
        fileHash = skillContentHash(matched);
        decision = skillAutoLoadDecision(matched, fileHash, host.cfg.plugins?.approvedSkills ?? [], host.deniedWorkspaceSkills);
      }
      if (decision === "ask") {
        let ok = false;
        try {
          ok = await host.ui.approveTool("skill", {
            name: `skill:${matched.name}`,
            args: {
              dir: matched.dir,
              _safety_reason:
                `a WORKSPACE skill (model-writable project content) matched this task and wants to inject its instructions ` +
                `into the model's context (hash ${fileHash}). Approve once; editing the file asks again.`,
            },
          });
        } catch { /* a failing gate denies */ }
        if (ok) {
          const approvedSkills = [...(host.cfg.plugins?.approvedSkills ?? []), { name: matched.name, hash: fileHash }];
          host.cfg = { ...host.cfg, plugins: { ...host.cfg.plugins, approvedSkills } } as Config;
          saveConfigPartial({ plugins: { ...host.cfg.plugins } } as Partial<Config>);
          decision = "inject";
        } else {
          host.deniedWorkspaceSkills.add(fileHash);
          decision = "skip";
          host.ui.warn(`⚠ workspace skill "${matched.name}" denied — its instructions were NOT loaded`);
        }
      }
      if (decision === "inject") {
        const cap = (host.pluginHost as unknown as { skillCap?: number }).skillCap ?? 12_000;
        const rendered = host.pluginHost.skills.render(matched.name, cap);
        if (rendered) {
          host.history.push({
            role: "user",
            content:
              `[system harness notice: auto-loaded skill, NOT user text] The task matches the "${matched.name}" skill ` +
              `(${matched.description}). Its full workflow follows — apply it for this task:\n\n${rendered.text}` +
              (rendered.truncated ? "\n…(skill body capped)" : ""),
          });
          host.ui.warn(`📚 skill "${matched.name}" auto-loaded for this task`);
        }
      }
    }
  } catch { /* skill matching is best-effort — never blocks the turn */ }

  // Phase 4.2: Dual-Role Pre-Execution Architectural Contract Planner (opt-in)
  if (
    dualRolePlannerEnabled(host.cfg) &&
    host.mode !== "plan" &&
    !host.taskState &&
    !host.turnGuardChat &&
    userText.trim().length >= 40
  ) {
    try {
      const contract = await host.runContractPlanner(userText, signal);
      if (contract) {
        host.history.push({
          role: "user",
          content:
            "[system harness notice: architectural contract, NOT user text]\n" +
            "<architectural_contract>\n" +
            contract +
            "\n</architectural_contract>\n" +
            "Follow these exact shared file paths, IDs, CSS selectors, data-* hooks, exports, and verification checks across every file you create or edit.",
        });
        host.ui.toolStatus("planner: cross-file interface contract ready");
      }
    } catch { /* planner is best-effort — never blocks execution */ }
  }
  // A1-3 — round-level failure pattern guards + A1-4 dup streak + A1-2
  // churn breaker: Phase 1c moved their per-turn lifecycle to ONE owner
  // (agent/round-guards.ts) — reset below preserves the fresh-per-turn
  // contract the run()-locals used to provide.
  const guards = host.roundGuards;
  // A1-5 — malformed-protocol guards (extracted to agent/guards.ts): the
  // streak is SHARED by the tel-dump and broken-block sites; the turn-total
  // cap never resets (junk✓→junk→junk→✓… used to defeat streak caps)
  const malformedGuard = new MalformedGuard();
  // Native path: empty rounds (analysis ate the whole budget → no text, no
  // tool calls) get a bounded number of continuation nudges before giving up.
  let emptyNudges = 0;
  // NARRATION GUARD budget (live 07/11 hard-bench: the model answered a
  // big workspace task with a one-line "→ creating X…" announcement and
  // the turn ended "complete" with ZERO tool calls — twice in a row).
  let narrationNudges = 0;
  // USER-VISIBLE warn budgets moved INTO MalformedGuard (telDumpWarns /
  // malformedWarns) with their state. Feedback to the model continues
  // regardless; only the chat noise is capped.
  // consecutive generation-cut rounds (finish_reason "length" + nothing
  // produced) — reset the moment the model produces anything at all
  let lengthStreak = 0;
  let turnLengthCuts = 0;
  // consecutive truncated tool-call rounds (cut mid-<mtool> by maxTokens) —
  // bounded separately from MalformedGuard so honest split feedback runs first
  let truncatedCallStreak = 0;
  // context-exceed auto-shrinks this turn (bounded: 2 self-heals max)
  let ctxShrinks = 0;
  let emergencyWindow = false;
  // A1-6 — refusal/claim challenge budget moved to RefusalChallengeGuard
  // Native path: unverified success reports — the model ANSWERED "done"
  // without executing a single tool call this turn (seen live). Bounded
  // completion challenges force actual verification instead.
  let turnToolCalls = 0;
  // A1-6 — RefusalChallengeGuard owns the challenge budgets
  const refusalGuard = new RefusalChallengeGuard();
  // Native path: autonomous pipeline state
  let lastRoundHadError = false;
  let hadPriorFailure = false;
  let pendingVerification = false;
  // Package 13 Phase B: track whether the active failure came strictly from a
  // browser_*/computer_* UI tool (e.g. CDP detach) vs code/test failure.
  let lastRoundErrorWasUiTool = false;
  let uiOnlyFailureActive = false;
  // A1-7 — advisory-mode budget moved to AdvisoryGuard (agent/guards.ts)
  const advisoryGuard = new AdvisoryGuard();
  // EchoBreaker — an identical plain-text round after a redirect ends the
  // turn instead of paying for another identical round (live 07/11: the
  // model re-sent the same diagnosis twice after two "action required"
  // notices; the second notice re-anchored the loop it was meant to break).
  const echoBreaker = new EchoBreaker();
  // Deep RCA #5: catch verbatim-prose / dup-blocked loops even when a blocked
  // tool call rides along (EchoBreaker only inspects tool-free replies).
  let dupOrEchoLoopStreak = 0;
  let lastRoundProseNorm = "";
  let verificationNudges = 0;
  let intentRecoveryNudges = 0;
  let unverifiedConcludeNudges = 0;
  let uiVerifyNudges = 0;
  let preDeliveryStaticNudges = 0;
  let taskPlanNudges = 0;
  let unverifiedEditStreak = 0;
  let budgetWarningSent = false;
  let budgetExtensionGranted = false;
  let postReviewExtraRounds = 0;
  let detectedUi: DetectedUiApp = { surface: "none", entryFile: "" };
  let reviewCalledThisTurn = false;
  let reviewNudgedThisTurn = false;
  let dualAutoReviewRan = false;
  let reviewerIncompleteThisTurn = false;
  let verifiedExecutionSuccess = false;
  /** Deep RCA Phase 3B: bounded budget for post-READY_TO_DELIVER interactive
   *  UI rounds so healthy follow-up clicks/snapshots work, while 30-round
   *  post-verification form-filling churn still triggers READY_TO_DELIVER. */
  let postReadyUiRounds = 0;
  // COLLAPSE RECOVERY (item 3, bench 0 / A-2): per-turn ladder budget —
  // attempt 1 re-issues with a [system harness notice], attempt 2 re-issues
  // with thinking suppressed + temperature 0.5. Both consumed → the turn
  // reports empty-response honestly (and the UI offers Retry).
  let collapseRetries = 0;
  let pendingCollapseAttempt = 0;
  // EDIT-CHURN circuit breaker state — Phase 1c: owned by host.roundGuards
  host.spawnedPorts.clear();
  host.deniedApprovalsTurn.clear();
  host.verification.resetTurn();
  host.uiGate.resetTurn();
  host.cmdLoop.reset();
  host.hangGuard.reset();
  host.pendingBashTimeoutCap = null;
  host.turnFailedBashOutputs = [];
  // reality-anchor reset (lockCollapsed) — DEEP AUDIT P3: roundCounter was
  // reset and read but NEVER incremented (the anchor was a boolean in
  // disguise); the round loop increments it now.
  host.roundCounter = 0;
  host.lastToolRound = 0; // W2 (E2E 11/11): analysis-paralysis guard baseline
  host.w2Escalations = 0;
  host.lastGreenVerificationStep = -1;
  host.editsAfterLastGreen = 0;
  host.forceWriteOnlyForFile = "";
  // Sync stale "All planned files verified" banner when a new follow-up request starts
  if (
    host.taskState &&
    host.taskState.nextStep === "All planned files verified" &&
    userText.trim().length >= 12 &&
    !isResumePrompt(userText)
  ) {
    host.taskState.nextStep = userText.trim().replace(/\s+/g, " ").slice(0, 140);
    host.ui.taskPlanUpdated?.({ ...host.taskState });
  }
  host.roundGuards.reset();
  host.thinkingPolicy.resetForTurn();
  host.phaseFsm.reset();
  host.filesWrittenTurn.clear();
  host.verifiedExecutionTurn = false;
  host.suspiciousInstructionFiles.clear();
  host.turnDiffs = [];
  host.readFileCountTurn.clear();
  host.readWindowCountTurn.clear();
  host.consecutiveSingleEditPath = "";
  host.consecutiveSingleEditCount = 0;
  host.lastRoundFailed = false;
  host.uiE2EPendingTurn = false;
  host.planGateBlocks = 0;
  host.planGateOpen = false;
  host.consecutivePlanNoOps = 0;
  host.lastPlanStateSnap = "";
  host.planSameStateCalls = 0;
  host.reflectionPending = false;
  host.reflectionBlocks = 0;
  host.wmapDirty = true;
  host.turnUserText = userText;
  // ABORT-DRAIN (deep dive 2026-11-15): the abort returns below leave the
  // round's tool-execution queue in flight — the finally must wait for it,
  // or a late write/edit lands AFTER the snapshot flush and is never captured.
  let activeScan: RoundScanner | null = null;
  try {
  // R3 (session RCA 10/11): an EMPTY model reply (nudge path below) is a
  // harness retry, not task progress — its round must not consume budget.
  // Bounded: the nudge budget is 2 per streak (reset only by real work).
  let freeRound = false;
  for (
    let step = 0;
    step < guards.budget(host.cfg.maxIterations) + postReviewExtraRounds;
    step += freeRound ? 0 : 1, freeRound = false
  ) {
    // UX 2.0 STOP HARDENING: check the abort signal at the TOP of every
    // round. Between rounds the loop runs tools/guards/nudges that may not
    // observe the signal — without this check a user Stop could keep the
    // turn spinning for many more rounds (live 01/11: 29 rounds past stop).
    if (signal?.aborted) {
      // ABORT OUTCOME FIX (deep dive 2026-11-15): an aborted turn used to
      // keep the initializer's "completed" — runTeardown then treated it as
      // finished (B3 learnings, objective-guard completion check) and the
      // goal anchor promoted an unfinished task to COMPLETED. "unverified"
      // is the honest default (the UI shows its own ⏹ stopped dim first).
      host.turnOutcome = "unverified";
      host.ui.warn("stopped");
      return;
    }
    // round-start telemetry: the UI arms its live 🧠 Thinking timer for the
    // model round about to start (request latency = visible thinking time)
    if (typeof (host.ui as AgentUi).roundStart === "function") (host.ui as AgentUi).roundStart!();
    host.roundCounter++;
    host.thinkingPolicy.startRound();
    // W2 — ANALYSIS-PARALYSIS GUARD (E2E 11/11 snake/library RCA): with a
    // huge restored context the model spiraled in thinking-only rounds
    // (19,819 events, ZERO tool executions) on a two-line fix. After 4
    // tool-less rounds inject force-action; the existing empty-response
    // machinery stays the honest backstop if it still cannot act.
    if (host.mode !== "plan" && host.roundCounter - host.lastToolRound >= 4 && host.roundCounter - host.lastToolRound < 4 + (host.w2Escalations * 2 || 0) + 1) {
      if (host.w2Escalations < 3) {
        host.w2Escalations++;
        host.pushToolResult('protocol',
          'ANALYSIS PARALYSIS: you have spent ' + (host.roundCounter - host.lastToolRound) + ' rounds with ZERO tool execution. ' +
          'Stop analyzing. Issue ONE tool call NOW: read the exact file you intend to change, or run the ONE command that unblocks you — then edit. ' +
          'Thinking without executing is the failure mode itself.');
        host.ui.warn('⚠ ' + (host.roundCounter - host.lastToolRound) + ' rounds without any tool execution — force-action sent (' + host.w2Escalations + ')');
      }
    }
    // WORKSPACE MAP refresh (ROADMAP 1.4 + KV-cache hygiene RCA 2026-11-23):
    // rebuild on turn start or when new files were created so pure read/bash/
    // in-place edit rounds keep history[0] byte-identical for KV cache hits.
    await host.ensureSysEnv();
    if (host.history[0]?.role === "system" && (step === 0 || host.wmapDirty)) {
      host.history[0].content = host.buildSystemPrompt();
      host.wmapDirty = false;
    }
    host.thinkingPolicy.applyPreRequestSuppression(host.provider);
    await host.flushPendingSnapshot(); // ROADMAP 0.1: land last round's batch as one snapshot
    // Phase 1a: the prompt-window construction (emergency tier, compaction,
    // task-state/session-files/plan-required anchors) moved VERBATIM to
    // agent/round-context.ts — run() orchestrates, round-context builds.
    const base = await buildRoundBase({
      history: host.history,
      emergencyWindow,
      turnToolCalls,
      sessionFiles: host.sessionFiles,
      taskState: host.taskState,
      anchor: host.taskStateAnchor(),
      tokenBudget: host.tokenBudget(),
      fitToBudget: (h, b) => host.fitToBudget(h, b),
    });
    host.lastEstTokens = estimateRoundTokens(base);

    const stream = host.ui.assistantStreamStart();
    // Phase 1b: the round-execution machinery (live <mtool> scan, duplicate
    // gate, batching-law counter, ordered exec queue) moved VERBATIM to
    // agent/round-executor.ts — run() feeds deltas and consumes the results.
    const scan = new RoundScanner({
      gemmaFamily: host.gemmaFamily,
      harmonyFamily: host.harmonyModel,
      supervisorGuards: host.supervisorGuards,
      stream,
      execToolCall: (call, c, ro, native) => host.execToolCall(call, c, ro, native, signal),
      onLiveCall: () => turnToolCalls++,
      signal,
    });
    const { collect, failedBlocks, roundCalls, roundOutputs } = scan;
    activeScan = scan;
    host.activeScanRef = scan;
    // Snapshot whether the reflection gate was already armed BEFORE this round ran,
    // so a REFLECTION: in a round that newly triggers armReflection() cannot disarm itself.
    const reflectionWasPendingAtRoundStart = host.reflectionPending;

    let choice: Awaited<ReturnType<typeof host.provider.chatAuto>> | undefined;
    try {
      if (host.nativeTools) {
        // harmony model: STREAMING request with a real tools: array —
        // content deltas stream as live narration, reasoning deltas stream
        // into the 🧠 thought card, and llama.cpp delivers tool_calls as
        // accumulated fragments. ANY failure falls back to the blocking
        // chatTools call (Kobold parses tool_calls only non-streaming).
        const streamDiffCb = (host.ui as AgentUi).toolStreamPreview;
        const streamTracker = streamDiffCb
          ? createToolStreamTracker(`r${host.roundCounter}`, (p) => streamDiffCb.call(host.ui, p))
          : null;
        try {
          choice = await host.provider.chatToolsStream(
            base, host.toolSchemas(), scan.onDelta,
            (d) => (host.ui as AgentUi).thinkingDelta?.(d),
            signal,
            streamTracker ? streamTracker.onDelta : undefined,
          );
          streamTracker?.flush();
        } catch (streamErr) {
          if (signal?.aborted) throw streamErr;
          // Deterministic HTTP 4xx rejections (context overflow, tools-not-supported,
          // auth/bad-request) must NOT replay blindly onto blocking chatTools — let
          // the outer catch self-heal (context shrink / legacy text fallback) immediately.
          if (streamErr instanceof ProviderError && (streamErr.status ?? 0) >= 400 && (streamErr.status ?? 0) < 500) {
            throw streamErr;
          }
          choice = await host.provider.chatTools(base, host.toolSchemas(), signal);
          if (choice.content) scan.onDelta(choice.content);
        }
      } else {
        choice = await host.provider.chatAuto(
          base,
          scan.onDelta,
          signal,
          (d) => (host.ui as AgentUi).thinkingDelta?.(d),
        );
      }
    } catch (err) {
      if (signal?.aborted) {
        // drop the interrupted user turn BY IDENTITY, and only while it is
        // still the LAST entry (final-audit 4 P1): slice(0,-1) was correct
        // in round 1 alone — in any later round the tail is the previous
        // round's tool result, and removing it severed an assistant
        // tool_call from its result (harmony Jinja 500 on resume). From
        // round 2 the history is already pair-consistent (the partial
        // round below appends assistant text + results for what ran).
        if (host.history[host.history.length - 1] === turnUserMsg) {
          host.history.pop();
        }
        // ABORT FLUSH (final deep dive 2026-11-15): the RoundScanner executes
        // <mtool> blocks DURING streaming — if the provider call then throws
        // on abort, those tools already mutated the disk but the round's
        // transcript never landed in history. Settle in-flight execs first
        // (drain may append more results), then record the partial round:
        // a restored session must not show mutations with no tool transcript.
        try { await scan.drain(); } catch { /* aborted mid-drain */ }
        const partial = scan.acc.trim();
        if (partial) {
          host.history.push({ role: "assistant", content: partial });
        }
        for (const r of collect) host.pushToolResult(r.name, r.output, r.test, r.native);
        host.turnOutcome = "unverified"; // abort is NOT a completion (see abort-outcome fix at loop top)
        host.ui.warn("stopped");
        return;
      }
      // NATIVE-TOOLS RUNTIME FALLBACK: if a backend (e.g. llama-server without
      // --jinja, older KoboldCpp, or a model rejecting `tools`) returns HTTP
      // 400/422/501 stating native tool calling is unsupported, downgrade cleanly
      // to the legacy <mtool> text protocol for this session and retry immediately.
      if (
        host.nativeTools &&
        err instanceof ProviderError &&
        (err.status === 400 || err.status === 422 || err.status === 501) &&
        /(?:tools?\s+(?:are|is)\s+not\s+supported|does\s+not\s+support\s+(?:tools?|function)|tool[_ ]?(?:call|use|choice)[^\n]{0,40}not\s+supported|require[sd]?\s+--?jinja|use\s+--?jinja|jinja[^\n]{0,40}tools?|unsupported[^\n]{0,40}\btools?\b)/i.test(err.message)
      ) {
        host.nativeTools = false;
        host.compactPin = null;
        if (host.history[0]?.role === "system") {
          host.history[0].content = host.buildSystemPrompt();
        }
        host.ui.warn(
          `⚠ Server rejected native tool_calls (${err.message.slice(0, 140)}) — switched to legacy <mtool> text protocol for this session. Pass --jinja on llama-server or switch Tool calling protocol to Legacy text in Settings.`,
        );
        freeRound = true;
        continue;
      }
      // CONTEXT-EXCEED SELF-HEALING (radical RCA 30/10 13:12: a request of
      // 18582 tokens hit "exceeds the available context size (16384)" and
      // 400-killed a nearly-DONE task). Parse the real context out of the
      // server's own error, shrink the budget, and RETRY the round — the
      // next fitToBudget compacts aggressively and the task survives.
      if (err instanceof ProviderError && err.status === 400 && ctxShrinks < 2) {
        const msg = err.message;
        const nctxMatch =
          /(?:n_ctx|max_context_length|available context size|context (?:size|length))[:=\s]*\(?(\d+)/i.exec(msg) ||
          /\((\d+)\s*tokens?\)[^\d]*$/i.exec(msg);
        const reqMatch = /request \((\d+) tokens?\)/i.exec(msg);
        const rawNctx = nctxMatch ? Number(nctxMatch[1]) : 0;
        const rawReq = reqMatch ? Number(reqMatch[1]) : 0;
        let parsed = rawNctx
          ? rawNctx
          : rawReq
            ? Math.max(4096, Math.floor(rawReq * 0.72))
            : 0;
        if (ctxShrinks === 1 && parsed > 0) {
          parsed = Math.max(4096, Math.floor(Math.min(host.serverCtxTokens ?? parsed, parsed) * 0.75));
        }
        if (parsed >= 2048 && /exceeds|context size|too (large|long)|maximum context/i.test(msg)) {
          host.serverCtxTokens = parsed;
          ctxShrinks++;
          if (!host.ctxBudgetWarned) {
            host.ctxBudgetWarned = true;
            host.ui.warn(`⚠ server context exceeded (${parsed} tokens) — prompt auto-compacted to fit; continuing the task`);
          }
          continue; // same round, freshly budgeted
        }
      }
      // NON-DESTRUCTIVE EMERGENCY WINDOW (last resort before death): after 2
      // shrink attempts still exceeding — switch the REQUEST window (`base`)
      // to the minimal slice (system + pinned task + session files + last 4
      // compressed messages) WITHOUT wiping `host.history`.
      const isCtxError =
        err instanceof ProviderError &&
        err.status === 400 &&
        /exceeds|context size|too (large|long)|maximum context/i.test(err.message);
      if (isCtxError && ctxShrinks < 3) {
        ctxShrinks = 3;
        emergencyWindow = true;
        host.compactSummary = null; // force a fresh Tier-2 ledger
        host.compactPin = null;
        host.serverCtxTokens = Math.max(4096, Math.floor((host.serverCtxTokens ?? 12288) * 0.65));
        host.ui.warn("⚠ context still overflowing after compaction — emergency truncation applied, task continues");
        continue;
      }
      throw err;
    } finally {
      stream.end();
    }

    // wait for any tool execution still in flight when the stream ended
    await scan.drain(); // Phase 1b: ordered queue lives in the scanner

    // SELF-CALIBRATION (ROADMAP 0.4/0.5): steer the budget correction with
    // the server's REAL prompt count for THIS request (usage chunk).
    // Initial value 1.25 = the code/JSON safety margin from the deep RCA;
    // every sample EMA-blends the real measurement on top of that prior.
    if (choice?.promptTokens && host.lastEstTokens > 100) {
      const f = Math.min(4, Math.max(0.5, choice.promptTokens / host.lastEstTokens));
      host.tokCorrection = Math.min(4, Math.max(0.5, host.tokCorrection * 0.7 + f * 0.3));
    }

    const nativeMeta = (() => {
      let src = choice?.toolCalls ?? [];
      if (!src.length && choice?.rawContent) {
        if (host.gemmaFamily) {
          const gtel = extractGemmaTel(choice.rawContent, new Set(host.tools.keys()));
          if (gtel.length) src = gtel.map((t) => t.native);
        } else {
          // Kobold failed to convert the model's commentary tool-call → recover
          // it FROM THE LEAK TEXT itself (to=functions.write… code{JSON})
          const tel = extractHarmonyTel(choice.rawContent, new Set(host.tools.keys()));
          if (tel.length) src = tel.map((t) => t.native);
        }
      }
      if (!src.length && host.gemmaFamily && choice?.reasoning) {
        const gtel = extractGemmaTel(choice.reasoning, new Set(host.tools.keys()));
        if (gtel.length) src = gtel.map((t) => t.native);
      }
      // DEEP AUDIT P1-9 (harmony twin of the gemma arm above): on KoboldCpp
      // gpt-oss the model's trained tool-call syntax lands in the REASONING
      // channel while content stays empty — but only rawContent was scanned,
      // so a fully-formed native call was silently dropped into an
      // empty-round nudge loop. Scan the reasoning channel too.
      if (!src.length && host.harmonyFamily && !host.gemmaFamily && choice?.reasoning) {
        const htel = extractHarmonyTel(choice.reasoning, new Set(host.tools.keys()));
        if (htel.length) src = htel.map((t) => t.native);
      }
      return src;
    })();
    const text = choice?.content ?? scan.acc;
    // Harmony REASONING channel (live-probed on KoboldCpp gpt-oss): the
    // model's analysis AND its trained tool-call syntax
    // (`…<|channel|>commentary to=write <|constrain|>json<|message|>{…}`)
    // are routed to `delta.reasoning_content` while `content` stays EMPTY —
    // a fully-formed write call sat in reasoning with finish=stop and
    // content "". Scan it for tool calls; NEVER display or store it (it is
    // the model's thinking, not the reply).
    const reasoningText = choice?.reasoning ?? "";
    // Tolerant pass over blocks the live scanner did NOT execute:
    //  a) leftovers after scanPos (e.g. an unclosed final block cut by max-tokens)
    //  b) closed-but-unparsable blocks captured during scanning (repair attempt)
    const calls = extractToolCalls(text.slice(scan.scanPos));
    for (const body of failedBlocks) {
      for (const c of extractToolCalls(`<mtool>${body}</mtool>`)) calls.push(c);
    }
    // Calls recovered POST-stream (tel syntax / reasoning channel) — they are
    // NOT part of the assistant's stored <mtool> text, so the turn's history
    // content gets them synthesized as real <mtool> blocks (protocol coherence).
    const recoveredNoBlock: ParsedToolCall[] = [];
    const seenRecovered = new Set([...roundCalls, ...calls].map((c) => callSignature(c)));
    const pushRecovered = (c: ParsedToolCall): void => {
      const k = callSignature(c);
      if (seenRecovered.has(k)) return; // same call also arrived via content/blocks
      seenRecovered.add(k);
      calls.push(c);
      recoveredNoBlock.push(c);
    };
    // TEXT-protocol harmony recovery (gpt-oss on the gemma architecture):
    // the model sometimes speaks its TRAINED tool-call syntax as plain text
    // (to=functions.X code{…}) instead of <mtool> blocks — recover those
    // calls from the raw text. Gemma output never contains that shape →
    // this never fires for it (gated on harmonyFamily).
    if (!host.nativeTools && host.gemmaFamily) {
      if (text.includes("call:") || text.includes("<|tool_call")) {
        for (const t of extractGemmaTel(text, new Set(host.tools.keys())))
          for (const n of host.normalizeNativeCall(t.native)) pushRecovered(n.call);
      }
      if (reasoningText) {
        for (const c of extractToolCalls(reasoningText)) pushRecovered(c);
        if (reasoningText.includes("call:") || reasoningText.includes("<|tool_call")) {
          for (const t of extractGemmaTel(reasoningText, new Set(host.tools.keys())))
            for (const n of host.normalizeNativeCall(t.native)) pushRecovered(n.call);
        }
      }
    } else if (!host.nativeTools && host.harmonyFamily && (text.includes("to=") || text.includes("tool="))) {
      for (const t of extractHarmonyTel(text, new Set(host.tools.keys())))
        for (const n of host.normalizeNativeCall(t.native)) pushRecovered(n.call);
    }
    if (!host.nativeTools && host.harmonyFamily && !host.gemmaFamily && reasoningText) {
      // <mtool> blocks the model wrote inside its analysis channel
      for (const c of extractToolCalls(reasoningText)) pushRecovered(c);
      // trained tel syntax inside the reasoning/analysis channel
      if (reasoningText.includes("to=") || reasoningText.includes("tool=")) {
        for (const t of extractHarmonyTel(reasoningText, new Set(host.tools.keys())))
          for (const n of host.normalizeNativeCall(t.native)) pushRecovered(n.call);
      }
    }
    // QWEN DRIFT RECOVERY (deep RCA session1 14:22-14:24: under KV stress the
    // model drifts from <mtool> to its PRE-TRAINED <tool_call>/<function=>
    // syntax; each drift round burned the malformed budget → 4-strike
    // protocol collapse). Recover the trained shapes into real calls — they
    // are synthesized into the stored turn as proper <mtool> blocks — and
    // strip the drift spans from the kept text so history never re-teaches
    // the drifted shape. Unparsable drift (the `{"tool>` garbage) yields no
    // call → the MalformedGuard still teaches that one.
    let driftStripped = text;
    if (!host.harmonyModel && !host.gemmaFamily && nativeMeta.length === 0) {
      const drift = extractQwenDrift(text, new Set(host.tools.keys()));
      for (const c of drift.calls) pushRecovered(c);
      if (drift.calls.length) {
        for (const s of drift.spans) driftStripped = driftStripped.replace(s, "");
      }
      if (reasoningText) {
        const driftR = extractQwenDrift(reasoningText, new Set(host.tools.keys()));
        for (const c of driftR.calls) pushRecovered(c);
      }
    }
    // FENCED / BARE-JSON recovery (harmony text protocol): the tool call
    // arrives WITHOUT any <mtool> tags — wrapped in a ```json fence, or as
    // the bare {"name":…,"args":…} object the whole reply consists of.
    // Without this lift the fenced shape dies as a "malformed" round and
    // the bare shape ENDS THE TURN with raw JSON as the final answer.
    // Runs only when nothing else was recovered this round (no double-exec)
    // and only for known tool names (prose JSON is never a call).
    if (!host.nativeTools && host.harmonyFamily && calls.length === 0 && roundCalls.length === 0 && recoveredNoBlock.length === 0) {
      const fenced = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
      const trimmed = text.trim();
      const bare = trimmed.startsWith("{") && trimmed.endsWith("}") ? [trimmed] : [];
      const validNames = new Set(host.tools.keys());
      for (const body of [...fenced, ...bare]) {
        for (const c of extractToolCalls(`<mtool>${body}</mtool>`))
          if (validNames.has(c.name)) pushRecovered(c);
      }
    }
    // FINAL-channel recovery (live session [62]/[69]: the user asked a
    // question and got an EMPTY round — Kobold routed the FINAL channel
    // into reasoning too: content "" + no calls + finish=stop, while the
    // full answer sat in reasoning after `<|channel|>final<|message|>`).
    // Lift that tail into the round text so it is displayed and stored as
    // the real reply instead of triggering an empty-round nudge.
    let finalFromReasoning = "";
    if (host.harmonyFamily && !text.trim() && calls.length === 0 && reasoningText) {
      const KEY = "<|channel|>final<|message|>";
      const idx = reasoningText.lastIndexOf(KEY);
      if (idx >= 0) {
        finalFromReasoning = reasoningText
          .slice(idx + KEY.length)
          .replace(/<\|end\|>\s*$/, "")
          .trim();
      }
    }
    const roundText = finalFromReasoning || driftStripped;
    // Harmony-leak cleanup for DISPLAY/HISTORY only — channel junk never
    // reaches the conversation; scanning above uses the RAW text. Includes
    // the marker-less "final" head Kobold leaves glued to the reply and the
    // tel-syntax narration spans recovered+executed above. No-op when
    // nothing is present (gemma → byte-identical).
    const hasHarmonyLeakMarkers =
      host.harmonyModel || /<\|channel\||assistantcommentary|to=functions\./i.test(roundText);
    const textClean = host.gemmaFamily
      ? collapseDegenerateRepetition(OpenAIProvider.stripGemma(roundText))
      : hasHarmonyLeakMarkers
        ? collapseDegenerateRepetition(
            stripTelNarration(
              (/<\|/.test(roundText) ? OpenAIProvider.stripHarmony(roundText) : roundText)
                .replace(/^(?:assistant)?final(?=[A-Za-z\u0600-\u06FF])/, "")
                // stray channel-label lines (live Can_project: a leaked final showed
                // "final" / "assistantfinal" as standalone lines and a trailing
                // "assistantassistant/>" run) — display/history cleanup only
                .replace(/(?:^|\n)\s*(?:assistant)?final\s*(?=\n|$)/g, "\n")
                .replace(/\s*(?:assistant\s*){2,}\/?>?\s*$/i, "")
                // harmony channel glue INSIDE the reply (live session 29/10 18:xx:
                // a channel token decoded marker-less mid-essay —
                // "…tests/test_auth.pyassistantعذرًا على الإرباك…"): "assistant"
                // glued DIRECTLY to an Arabic letter is a channel boundary, never
                // legitimate prose → drop the glue, keep the text
                .replace(/assistant(?=[\u0600-\u06FF])/g, ""),
            ),
          )
        : host.nativeTools
          ? collapseDegenerateRepetition(roundText)
          : roundText;
    let visible = textClean.replace(TOOL_BLOCK_RE, "").trim();
    let roundThinking = reasoningText;
    // ECHO DEDUP (live RCA 2026-11-12): hybrid-thinking models (Qwen) often
    // state the SAME step sentence in <think> AND in content — the timeline
    // then shows it twice (✦ Thought preview + narration line). The content
    // copy drives the narration; drop the thinking echo when it is that
    // same short text (equality, or containment within a sentence budget).
    {
      const vt = visible.trim();
      const tt = (roundThinking || "").trim();
      if (
        vt && tt && tt.length <= 200 &&
        (tt === vt || (vt.length <= 200 && (vt.includes(tt) || tt.includes(vt))))
      ) {
        roundThinking = "";
      }
    }
    // Gemma parity with gpt-oss: on a native tool-calling round, all narration
    // belongs in the `✦ Thought` row (never as stray prose bubbles between
    // tool cards). If Gemma placed its brief rationale in `content` instead of
    // `reasoning_content`, fold it into `roundThinking` and clear `visible`.
    if (host.gemmaFamily && host.nativeTools && nativeMeta.length > 0 && visible) {
      if (!roundThinking.trim()) roundThinking = visible;
      visible = "";
    }
    // clean round text for streaming UIs: replace their accumulated raw
    // deltas with THIS (protocol-noise-free) text so tel leaks / channel
    // words never stay on screen. Optional — TUI ignores it.
    if (typeof (host.ui as AgentUi).assistantRound === "function")
      (host.ui as AgentUi).assistantRound!(visible, (roundThinking || "").slice(0, 4000) || undefined);

    // NATIVE: do NOT store fully-empty assistant turns (no text, no calls) —
    // an accumulation of empty assistant messages between "continue" nudges
    // teaches the model the despair pattern ("we cannot finish… sorry") and
    // pollutes the template. The text protocol keeps its exact behavior.
    // ── COLLAPSE RECOVERY (item 3, bench 0 / A-2, 2026-11-13) ──────────────
    // A reply that follows an executed tool and is DEGENERATE — empty, a
    // leaked special token (<|mask_start|> family: the model died mid-decode
    // — live: A-2 round 3), or thinking with neither visible text nor a tool
    // call — is a PROTOCOL COLLAPSE, not a summary. Ladder (max 2 attempts,
    // each burns a normal budget step):
    //   1. [system harness notice] — the context CHANGES around the retry.
    //   2. thinking suppressed + temperature 0.5 for THIS request only.
    // The collapsed text never re-teaches the leak: it is NOT pushed into
    // history (nothing meaningful remains once the tokens are stripped).
    // <mtool> blocks inside the THINKING channel are never executed — they
    // are logged as tool-in-thought evidence only.
    const leakInRound = DEGENERATE_FINAL_RE.test(roundText) || DEGENERATE_FINAL_RE.test(reasoningText);
    const emptyAfterTools =
      !visible && roundCalls.length === 0 && nativeMeta.length === 0 &&
      calls.length === 0 && recoveredNoBlock.length === 0 && !finalFromReasoning;
    const thinkingOnly =
      !visible && !emptyAfterTools && (roundThinking ?? "").trim().length > 0 &&
      roundCalls.length === 0 && nativeMeta.length === 0 && calls.length === 0 && recoveredNoBlock.length === 0;
    const collapsedRound =
      !host.harmonyModel && !host.gemmaFamily &&
      host.lastToolRound > 0 && host.roundCounter > host.lastToolRound &&
      choice?.finishReason !== "length" &&
      (leakInRound || (!host.nativeTools && (emptyAfterTools || thinkingOnly)));
    if (pendingCollapseAttempt > 0 && !collapsedRound) {
      host.ui.warn(`✓ collapsed round recovered: attempt ${pendingCollapseAttempt} succeeded at round ${host.roundCounter} — the turn continues normally.`);
      pendingCollapseAttempt = 0;
    }
    if (collapsedRound && collapseRetries < 2) {
      collapseRetries++;
      pendingCollapseAttempt = collapseRetries;
      const ctxTokens = estimateMessagesTokens(host.history);
      const leak = (roundText.match(/<\|[a-z_][a-z0-9_]{1,30}\|>/i) ?? reasoningText.match(/<\|[a-z_][a-z0-9_]{1,30}\|>/i) ?? ["(none)"])[0];
      // tool-in-thought: a <mtool> block inside the THINKING channel is
      // evidence, never an execution (Qwen text protocol — harmony recovers
      // reasoning calls by design elsewhere).
      const toolInThought = !host.harmonyFamily && !host.gemmaFamily && extractToolCalls(reasoningText).length > 0;
      host.ui.warn(
        `⚠ collapsed round recovered (attempt ${collapseRetries}/2): round=${host.roundCounter} ctx≈${ctxTokens} tokens leak=${leak} toolInThought=${toolInThought ? "yes" : "no"} — ` +
          (collapseRetries === 1
            ? "re-issuing with a [system harness notice] (the context changes around the retry)"
            : "re-issuing with thinking suppressed + temperature 0.5 (this request only)"),
      );
      if (toolInThought) {
        host.ui.warn(`⚠ tool-in-thought logged, NOT executed: ${thoughtToolSummary(reasoningText)} — re-issue the call in a proper <mtool> block.`);
      }
      if (collapseRetries === 2) {
        host.thinkingPolicy.armCollapseLadder(host.provider, 0.5);
      }
      if (collapseRetries === 1) {
        host.history.push({
          role: "user",
          content: harnessNotice(
            "round recovery",
            "Your previous reply was CUT MID-DECODE (empty or leaked special tokens right after a tool result). " +
              "The tool results above are FRESH — react to the LATEST one now: issue the NEXT concrete step as a proper tool call, or a clean short summary if (and only if) the task is verified done. " +
              "Never emit special tokens like <|mask_start|>; keep the reply short and complete.",
            host.history,
          ),
        });
      }
      continue;
    }

    const pushedText = collapseRepeatedBlocks(textClean);
    // HISTORY HYGIENE (Deep RCA 22/11 webpage-canagent + glm test):
    // When maxTokens cuts off an unclosed trailing <mtool> block:
    //  1) NEVER inject a synthetic `[truncated <mtool> ...]` stub inside
    //     role:"assistant" — models (observed live on GLM-4.7-Flash) few-shot
    //     imitate any synthetic assistant stub as their tool-call syntax!
    //  2) Strip ONLY the trailing unclosed `<mtool>...` tail after the last
    //     `</mtool>`, preserving any valid CLOSED blocks in a mixed round.
    //  3) Keep all truncation diagnostics strictly in role:"user" (<mresult>).
    const hasTruncatedCall = calls.some((c) => c.args.__truncated === true);
    const cutMidMtool =
      choice?.finishReason === "length" &&
      /<mtool\b/i.test(text) &&
      !/<\/mtool>\s*$/i.test(text.trim()) &&
      roundCalls.length === 0 &&
      nativeMeta.length === 0;
    let historyContent: string;
    if (hasTruncatedCall || (cutMidMtool && calls.length === 0)) {
      const lastClose = pushedText.lastIndexOf("</mtool>");
      const searchFrom = lastClose >= 0 ? lastClose + 8 : 0;
      const danglingOpen = pushedText.slice(searchFrom).search(/<mtool\b/i);
      historyContent = danglingOpen >= 0
        ? pushedText.slice(0, searchFrom + danglingOpen).trim()
        : pushedText.trim();
    } else {
      // Recovered calls get REAL <mtool> blocks synthesized into the stored
      // turn — on replay the model must see its own executed calls.
      historyContent = recoveredNoBlock.length
        ? pushedText.trim() +
          recoveredNoBlock.map((c) => `\n<mtool>\n${JSON.stringify({ name: c.name, args: c.args })}\n</mtool>`).join("")
        : pushedText.trim();
    }
    const skipEmptyTruncatedAssistant =
      (hasTruncatedCall || (cutMidMtool && calls.length === 0)) &&
      !historyContent &&
      nativeMeta.length === 0 &&
      collect.length === 0 &&
      recoveredNoBlock.length === 0;
    if (!skipEmptyTruncatedAssistant && (!host.harmonyFamily || historyContent || nativeMeta.length || collect.length || recoveredNoBlock.length)) {
      host.history.push({
        role: "assistant",
        content: host.gemmaFamily && host.nativeTools && nativeMeta.length ? "" : historyContent,
        ...(host.nativeTools && nativeMeta.length ? { toolCalls: nativeMeta } : {}),
        // ROADMAP (timeline restore): persist the round's thinking (capped)
        // so a restored session can rebuild the think cards, not just Q&A.
        ...(roundThinking && roundThinking.trim() ? { thinking: roundThinking.slice(0, 4000) } : {}),
        ...(choice.thinkingSignature ? { thinkingSignature: choice.thinkingSignature } : {}),
      });
    }
    // Collapse excessive text-protocol batching-law notices (>=3 held calls)
    // into ONE crystal-clear summary so a 14-file dump never floods history
    // with 12 repetitive <mresult> blocks (native tool_call_id replies stay
    // 1:1 untouched so OpenAI/Harmony/Anthropic templates never see orphans).
    const textHeldPaths: string[] = [];
    const nonHeldCollect: typeof collect = [];
    const rawTextHeld: typeof collect = [];
    for (const r of collect) {
      if (!r.native && r.output.startsWith("[batching law]")) {
        rawTextHeld.push(r);
        const pm = /Held call:\s*(?:write|edit)\s+(".*")/.exec(r.output);
        textHeldPaths.push(pm ? pm[1] : r.name);
      } else {
        nonHeldCollect.push(r);
      }
    }
    for (const r of nonHeldCollect) host.pushToolResult(r.name, r.output, r.test, r.native);
    let executedFinal = 0;
    let executedRealTools = collect.length;
    const nativeNorm = nativeMeta.flatMap((tc) => host.normalizeNativeCall(tc));
    const nativeCalls: ParsedToolCall[] = nativeNorm.map((n) => n.call);
    const merged = [...calls, ...nativeCalls];
    const finalTextHeldCalls: ParsedToolCall[] = [];
    type PlannedStep =
      | { kind: "skipped"; call: ParsedToolCall; native?: NativeToolCall }
      | { kind: "held"; call: ParsedToolCall; native?: NativeToolCall }
      | { kind: "exec"; call: ParsedToolCall; native?: NativeToolCall; parallelSafe: boolean };
    const planned: PlannedStep[] = [];
    for (let ci = 0; ci < merged.length; ci++) {
      const call = merged[ci];
      const native = ci >= calls.length ? nativeNorm[ci - calls.length]?.native : undefined;
      // Phase 1b: admission (dup gate + batching law + roundCalls bookkeeping)
      // lives in the shared scanner gate — identical semantics, one counter.
      const verdict = scan.admitFinal(call);
      if (verdict === "skipped") {
        planned.push({ kind: "skipped", call, native });
      } else if (verdict === "held") {
        planned.push({ kind: "held", call, native });
      } else {
        planned.push({ kind: "exec", call, native, parallelSafe: host.isParallelReadOnly(call) });
      }
    }
    for (let pi = 0; pi < planned.length; ) {
      const step = planned[pi];
      if (step.kind === "skipped") {
        // final-audit 4 P1 (native orphan): the assistant message above was
        // already pushed carrying ALL of nativeMeta's tool_calls — a skipped
        // duplicate must STILL receive its role:"tool" result, or the next
        // request sends an orphan tool_call and the harmony Jinja template
        // 500s. Text-protocol calls need no acknowledgment (the dup nudge
        // owns them), so only native ids are answered.
        if (step.native?.id) {
          host.pushToolResult(step.call.name, "[duplicate of a call already issued this round — not executed]", false, step.native);
        }
        pi++;
        continue;
      }
      if (step.kind === "held") {
        if (step.native?.id) {
          host.pushToolResult(step.call.name, batchHeldNote(step.call), false, step.native);
        } else {
          finalTextHeldCalls.push(step.call);
          textHeldPaths.push(JSON.stringify(step.call.args?.path ?? ""));
        }
        pi++;
        continue;
      }
      if (step.parallelSafe) {
        let end = pi + 1;
        while (end < planned.length) {
          const nxt = planned[end];
          if (nxt.kind !== "exec" || !nxt.parallelSafe) break;
          end++;
        }
        if (end - pi >= 2) {
          const batch: Array<{ call: ParsedToolCall; native?: NativeToolCall }> = [];
          for (let k = pi; k < end; k++) {
            const item = planned[k];
            if (item.kind !== "exec") break;
            turnToolCalls++;
            executedFinal++;
            if (item.call.args.__truncated !== true) executedRealTools++;
            batch.push({ call: item.call, native: item.native });
          }
          await host.execParallelReadBatch(batch, roundOutputs, signal);
          pi = end;
          continue;
        }
      }
      turnToolCalls++;
      executedFinal++;
      if (step.call.args.__truncated !== true) executedRealTools++;
      await host.execToolCall(step.call, undefined, roundOutputs, step.native, signal);
      pi++;
    }
    const totalTextHeld = rawTextHeld.length + finalTextHeldCalls.length;
    if (totalTextHeld >= 3) {
      host.pushToolResult(
        "write",
        `[batching law] ${totalTextHeld} write/edit calls were NOT executed this round (at most 2 file writes/edits run per round).\n` +
          `NONE of these files were created or modified yet: ${textHeldPaths.join(", ")}.\n` +
          `Work in small verified batches: issue at most 2 write/edit calls per reply, verify, then create the next batch.`,
        false,
      );
    } else {
      for (const r of rawTextHeld) host.pushToolResult(r.name, r.output, r.test, r.native);
      for (const c of finalTextHeldCalls) host.pushToolResult(c.name, batchHeldNote(c), false);
    }
    if (executedRealTools > 0) {
      truncatedCallStreak = 0;
    } else if (hasTruncatedCall) {
      truncatedCallStreak++;
      if (truncatedCallStreak >= 4) {
        host.ui.warn(
          `⚠ ${truncatedCallStreak} consecutive tool calls truncated by maxTokens${host.cfg.maxTokens ? ` (${host.cfg.maxTokens})` : ""} — stopped. Split the task or raise Max generation in Settings.`,
        );
        host.lockCollapsed();
        return;
      }
    }
    if (scan.mutatingHeld > 0)
      host.ui.warn("⚠ batching law: 2 file writes/edits max per round — first 2 executed, rest deferred with explicit notices");
    // PHANTOM-POLISH hard stop: after 2 locked rewrites the model STILL
    // tried a 3rd — the requested work is done and verified; end the turn.
    if (host.phantomStop) {
      host.ui.warn("⚠ task verified complete — turn ended: model kept rewriting finished files");
      return;
    }

    // ---- anti-repetition guard ---------------------------------------
    // (1) intra-message: identical failing calls repeated inside one streamed
    //     reply — execute at most 2 of them, then inject strategy feedback once.
    // (2) round-level: identical failing ROUNDS — feedback after 2, stop after 4.
    const sig = roundCalls.map((c) => `${c.name}\u0000${JSON.stringify(c.args)}`).join("|");
    const failed = outputFailed; // Phase 2: the ledger-free dialect lives in evidence.ts
    // RCA 2026-11-30: redundancy-blocked repeats of already-succeeded calls
    // are NOT runtime failures — exclude them from `allFailed` too (matching
    // roundHasFailure & currentRoundFailed below) so they never falsely fire
    // STOP EDITING / PERSISTENT_FAILURE on non-edit rounds.
    const actionableOutputs = roundOutputs.filter(
      (o) => !isDupAlreadySucceededOutput(o) && !(o && isNonFailureRefusal(o)),
    );
    const allFailed = actionableOutputs.length > 0 && actionableOutputs.every(failed);
    const toolsExecuted = collect.length > 0 || executedFinal > 0;
    let dupFeedbackSent = false;
    if (scan.dupSkipped) {
      // A1-4 — feedback flavor depends on WHY the repeat was churn: the
      // call already SUCCEEDED at least once this turn → success-variant
      const alreadySucceeded = roundCalls.some((c) => (host.successSig.get(callSignature(c)) ?? 0) >= 1);
      const dupVerdict = guards.dupStreak.observe(alreadySucceeded);
      host.pushToolResult(
        "protocol",
        dupVerdict.flavor === "success" ? DUPLICATE_SUCCESS_FEEDBACK : DUPLICATE_FEEDBACK,
      );
      host.ui.warn(dupVerdict.flavor === "success"
        ? "⚠ duplicate call blocked (already succeeded) — model redirected to the next step"
        : "⚠ duplicate failing call blocked within one message — strategy feedback sent");
      if (dupVerdict.stop) {
        host.ui.warn("⚠ 5 consecutive duplicate-call messages — stopped. Rephrase the task or start a new chat.");
        host.lockCollapsed();
        return;
      }
      // DEEP AUDIT P1-10: the old `continue` here skipped the ENTIRE
      // post-round bookkeeping (hang guard, cmd loop, verified-files,
      // spawn ports) for any round containing a duplicate — a hung bash in
      // a mixed round never advanced its streak. Fall through instead; the
      // dup-only case exits right after the failure-streak observe below.
      dupFeedbackSent = true;
    } else {
      guards.dupStreak.clear();
    }
    // A1-3 — failure-streak guards (RoundFailureGuard, agent/guards.ts):
    // 45+ consecutive all-failing rounds on ONE error were observed
    // blind-fixing from truncated pytest output. The args change every
    // round (so the identical-call guards stay silent) — catch the
    // PATTERN instead: every output of the round failed, round after
    // round; and the IDENTICAL round signature failing back-to-back.
    // STRUCTURED REFLECTION hand-off: identical-repeat failures belong to
    // the repeat guard (strategy feedback + hard stop); the reflection
    // gate arms only for DISTINCT wandering attempts.
    let identicalRepeat = false;
    let persistentFiredThisRound = false;
    {
      // T5 (session RCA 06/11): only a PASSING verification-class command
      // resets the failure streak — a mixed round (edit "succeeds" + red
      // pytest) now HOLDS it, so a whole red-test loop finally reaches the
      // diagnostic-first threshold instead of silently resetting forever.
      const verifiedThisRound = roundCalls.some(
        (c, i) =>
          isVerifyToolCall(c) &&
          roundOutputs[i] !== undefined &&
          !roundOutputs[i].startsWith("NO TEST FRAMEWORK DETECTED") &&
          verificationOutputOk(roundOutputs[i]),
      );
      const isNarrowVerifyCall = roundCalls.some(
        (c) =>
          c.name === "bash" &&
          typeof c.args.command === "string" &&
          /(?:::|\s-k\s)/.test(c.args.command),
      );
      const failedVerifyCall = roundCalls.some(
        (c, i) =>
          isVerifyToolCall(c) &&
          roundOutputs[i] !== undefined &&
          !roundOutputs[i].startsWith("NO TEST FRAMEWORK DETECTED") &&
          !roundOutputs[i].includes("already ran successfully") &&
          !isNonFailureRefusal(roundOutputs[i]) &&
          !verificationOutputOk(roundOutputs[i]),
      );
      const inRedPhaseForGuard =
        failedVerifyCall ||
        host.failedTestFilesTurn.size > 0 ||
        host.thinkingPolicy.inRedPhase;
      // Package 22 Phase B: a narrow single-test pass (`::` or `-k`) while other
      // test files remain failed in this turn resets only the same-error streak,
      // NEVER `totalFailStreak`.
      const resetTotalFailStreak = !(isNarrowVerifyCall && host.failedTestFilesTurn.size > 0);
      const errorFp = allFailed ? extractErrorFingerprint(roundOutputs) : "";
      const passedCount = failedVerifyCall ? extractPassedCount(roundOutputs) : null;
      const browserVerifiedThisRound =
        host.failedTestFilesTurn.size === 0 &&
        roundCalls.some(
          (c, i) =>
            (c.name === "browser_snapshot" && /\[DOM HEALTH\] OK/i.test(roundOutputs[i] ?? "")) ||
            (c.name === "browser_assert" && /ASSERT PASS/i.test(roundOutputs[i] ?? "")),
        );
      const rfVerdict = guards.roundFailure.observe(
        sig,
        allFailed,
        verifiedThisRound || browserVerifiedThisRound,
        errorFp,
        resetTotalFailStreak,
        inRedPhaseForGuard,
        passedCount,
      );
      for (const ev of rfVerdict.events) {
        if (ev.type === "inject") {
          let text = ev.text;
          if (ev.text === PERSISTENT_FAILURE_FEEDBACK) {
            persistentFiredThisRound = true;
            const digest = host.recentFailureDigest(3);
            if (digest.length) {
              text += "\nObserved recent errors in this session:\n- " + digest.join("\n- ");
            }
            // Arm structured reflection ONLY on non-edit (terminal/diagnostic/
            // dependency) failure loops — edit-churn loops are owned exclusively
            // by ChurnBreaker so the two guards never collide or double-arm
            // (RCA 2026-11-30; preserves guard-sim S2/V8 contracts).
            // Deep RCA #3: NEVER arm reflection silently — append REFLECTION_REQUIRED
            // whenever arming so the model immediately knows the gate is active.
            const isNonEditRound = roundCalls.every((c) => c.name !== "write" && c.name !== "edit");
            if (!rfVerdict.repeat && isNonEditRound) {
              if (!host.reflectionPending) text += "\n" + REFLECTION_REQUIRED;
              host.armReflection();
            }
          }
          host.pushToolResult("protocol", text);
        } else {
          host.ui.warn(ev.text);
        }
      }
      if (rfVerdict.stop) {
        // Package 12 Phase A: record the final test-failure summary in Task Plan
        // BEFORE early return so `Open issue` reflects the real failure (e.g.
        // `Tests failed: 1 failed`) instead of stale `Verification failed`.
        const failedVerifyNow = roundCalls.some(
          (c, i) =>
            isVerifyToolCall(c) &&
            roundOutputs[i] !== undefined &&
            !roundOutputs[i].startsWith("NO TEST FRAMEWORK DETECTED") &&
            !roundOutputs[i].includes("already ran successfully") &&
            !isNonFailureRefusal(roundOutputs[i]) &&
            !verificationOutputOk(roundOutputs[i]),
        );
        if (failedVerifyNow) {
          host.markTaskTestFailure(roundOutputs, roundCalls);
        }
        if (rfVerdict.repeat) host.lockCollapsed();
        else host.lockStalled();
        return;
      }
      identicalRepeat = rfVerdict.repeat;
    }

    // dup-only round (every call was a blocked duplicate): the feedback is
    // delivered — give the model its next round without re-triggering the
    // empty-round nudges below. Mixed rounds keep flowing into the full
    // bookkeeping (the audit fix).
    if (dupFeedbackSent && !toolsExecuted) continue;

    // Process-lifecycle registry: bash commands that SPAWNED something this
    // run contribute their ports to the end-of-turn teardown harness. The
    // model endpoint's own port is NEVER registered (RCA 2026-11-12) — the
    // classifier refuses binding it; this is the belt-and-braces half.
    for (let i = 0; i < roundCalls.length; i++) {
      const c = roundCalls[i];
      if (c.name !== "bash" || typeof c.args.command !== "string") continue;
      for (const p of extractSpawnPorts(c.args.command, roundOutputs[i])) {
        if (host.endpointPorts.includes(p)) continue;
        if (!host.spawnedPorts.has(p)) host.spawnedPorts.set(p, c.args.command);
      }
    }

    // EDIT-CHURN circuit breaker: N consecutive rounds editing the SAME
    // file with every run failing and no passing bash in between = blind
    // fixing. Pause the churn; force one diagnostic before the next edit.
    // Package 12 Phase A: exclude guard-blocked attempts (REFLECTION GATE /
    // FILE LOCKED / EDIT FROZEN) so blocked edits never poison ChurnBreaker
    // or immediately re-arm Reflection Gate right after acceptance.
    const touched: string[] = [];
    for (let i = 0; i < roundCalls.length; i++) {
      const c = roundCalls[i];
      const o = roundOutputs[i] ?? "";
      const blockedByGate =
        o.includes("REFLECTION GATE") ||
        o.includes("FILE LOCKED:") ||
        o.includes("EDIT FROZEN:") ||
        o.includes("EDIT NO-OP:") ||
        o.includes("TASK COMPLETE (supervisor)");
      if (!blockedByGate && (c.name === "write" || c.name === "edit") && typeof c.args.path === "string") {
        touched.push(c.args.path);
      }
    }
    const bashSucceeded = bashSucceededIn(roundOutputs); // Phase 2: evidence.ts
    // turn-scoped verification ledger (phantom-polish lock): ONLY a
    // verification-class command (test suite / compile check) that SUCCEEDS
    // marks files as verified — a diagnostic script run (`python
    // _runner.py` printing sys.path) passing is NOT verification. Live
    // bug: such a diagnostic passed right after a RED pytest and locked
    // every file as "verified", blocking the actual fix behind "file
    // locked" while tests stayed broken.
    for (const t of touched) host.filesWrittenTurn.add(normPath(t));
    // Two-Tier UI/GUI/Web E2E Gate (Session 2 RCA 2026-11-30):
    // Any landed mutation to non-test app code invalidates prior live UI proof,
    // and every round's real tool calls/outputs advance the Tier-2 checklist.
    const landedNonTestMutation = roundCalls.some((c, i) => {
      if ((c.name !== "write" && c.name !== "edit") || typeof c.args.path !== "string") return false;
      const out = roundOutputs[i] ?? "";
      if (/(?:^|\n)ERROR:|PLAN REQUIRED|FILE LOCKED|EDIT FROZEN|REFLECTION REQUIRED/.test(out)) return false;
      const rel = host.relPlanKey(c.args.path);
      return Boolean(rel) && !isTestOrHelperFile(rel) && !/agents\.md$/i.test(rel);
    });
    if (landedNonTestMutation) host.uiGate.noteCodeMutation();
    detectedUi = detectAppSurface(host.filesWrittenTurn, getCwd());
    const hasComputerTool = host.tools.has("computer_window");
    const hasBrowserTool = host.tools.has("browser_navigate");
    const wasUiSatisfied = host.uiGate.isSatisfied(detectedUi.surface, hasComputerTool, hasBrowserTool);
    host.uiGate.observeRound(roundCalls, roundOutputs, {
      surface: detectedUi.surface,
      entryFile: detectedUi.entryFile,
      hasComputerPlugin: hasComputerTool,
      hasBrowserPlugin: hasBrowserTool,
      cwd: getCwd(),
    });
    const uiSatisfiedNow = host.uiGate.isSatisfied(detectedUi.surface, hasComputerTool, hasBrowserTool);
    const uiE2EPending = detectedUi.surface !== "none" && !uiSatisfiedNow;
    host.uiE2EPendingTurn = uiE2EPending;
    // Phase 2: the round-level failure dialect lives in evidence.ts
    // A redundancy-blocked repeat of an ALREADY-SUCCEEDED command is NOT a
    // failing test — never clear `verifiedFiles` or mark `Verification failed`.
    const roundHasFailure = roundHasFailureSig(roundOutputs.filter((o) => !isDupAlreadySucceededOutput(o)));
    const redVerifyThisRound = roundCalls.some(
      (c, i) =>
        isVerifyToolCall(c) &&
        roundOutputs[i] !== undefined &&
        !roundOutputs[i].startsWith("NO TEST FRAMEWORK DETECTED") &&
        !isDupAlreadySucceededOutput(roundOutputs[i]) &&
        !isNonFailureRefusal(roundOutputs[i]) &&
        !verificationOutputOk(roundOutputs[i]),
    );
    if (redVerifyThisRound) {
      host.lastGreenVerificationStep = -1;
      guards.armRed();
      host.markTaskTestFailure(roundOutputs, roundCalls);
    } else if (roundHasFailure) {
      const failedScriptRan = roundCalls.some(
        (c, i) =>
          c.name === "bash" &&
          typeof c.args.command === "string" &&
          !isDupAlreadySucceededOutput(roundOutputs[i]) &&
          !verificationOutputOk(roundOutputs[i] ?? "") &&
          host.extractCommandScriptKeys(c.args.command).some((k) => host.isScriptFileKey(k) || host.isTestFileKey(k)),
      );
      if (failedScriptRan) host.markTaskTestFailure(roundOutputs, roundCalls);
    }
    let verifiedGreenThisRound = false;
    if (roundHasFailure) {
      host.verifiedFiles.clear();
    } else if (bashSucceeded) {
      const verifyRan = roundCalls.some(
        (c, i) =>
          isVerifyToolCall(c) &&
          !isUiSyntaxOnlyVerify(c, uiE2EPending) &&
          roundOutputs[i] !== undefined &&
          !roundOutputs[i].startsWith("NO TEST FRAMEWORK DETECTED"),
      );
      const failedVerify = roundCalls.some(
        (c, i) =>
          isVerifyToolCall(c) &&
          roundOutputs[i] !== undefined &&
          !roundOutputs[i].startsWith("NO TEST FRAMEWORK DETECTED") &&
          !verificationOutputOk(roundOutputs[i]),
      );
      if (failedVerify) {
        try { markVerdict(getCwd(), "red"); } catch { /* ledger best-effort */ }
      }
      const { executedPassKeys, ranFullRunner, ranBroadSuite, isNarrowSingleTest } =
        collectPassedVerificationScope(roundCalls, roundOutputs, {
          relPlanKey: (p) => host.relPlanKey(p),
          extractCommandScriptKeys: (cmd) => host.extractCommandScriptKeys(cmd),
          isTestFileKey: (k) => host.isTestFileKey(k),
        });
      for (const k of executedPassKeys) host.failedTestFilesTurn.delete(k);
      if (ranBroadSuite) {
        for (const k of [...host.failedTestFilesTurn]) {
          if (!host.isScriptFileKey(k)) host.failedTestFilesTurn.delete(k);
        }
      }
      if (verifyRan && !failedVerify) {
        verifiedGreenThisRound = true;
        const isProtectedUi = (rel: string): boolean =>
          isUiProtectedFile(rel, detectedUi, uiE2EPending, (k) => host.isTestFileKey(k), (k) => host.isScriptFileKey(k));
        for (const f of host.filesWrittenTurn) {
          const rel = host.relPlanKey(f);
          if (isProtectedUi(rel)) continue;
          host.verifiedFiles.add(f);
        }
        if (host.failedTestFilesTurn.size === 0) {
          host.lastGreenVerificationStep = host.roundCounter;
          host.editsAfterLastGreen = 0;
        }
        host.reflectionPending = false;
        host.thinkingPolicy.onVerificationGreen();
        guards.liftFreezes();
        const hasFailedKey = (rel: string): boolean => {
          if (host.failedTestFilesTurn.has(rel)) return true;
          const base = rel.split("/").pop() || "";
          return [...host.failedTestFilesTurn].some(
            (fk) => fk === rel || fk.endsWith("/" + rel) || rel.endsWith("/" + fk) || (Boolean(base) && fk === base),
          );
        };
        const wasExecutedAndPassed = (rel: string): boolean => {
          if (executedPassKeys.has(rel)) return true;
          return [...executedPassKeys].some((pk) => pk === rel || pk.endsWith("/" + rel) || rel.endsWith("/" + pk));
        };
        const filesToMarkDone: string[] = [];
        for (const f of host.filesWrittenTurn) {
          const rel = host.relPlanKey(f);
          if (!rel || isProtectedUi(rel)) continue;
          if (host.isScriptFileKey(rel)) {
            if (wasExecutedAndPassed(rel) && !hasFailedKey(rel)) filesToMarkDone.push(f);
          } else if (host.isTestFileKey(rel)) {
            if ((ranBroadSuite || wasExecutedAndPassed(rel)) && !hasFailedKey(rel)) filesToMarkDone.push(f);
          } else {
            if (host.failedTestFilesTurn.size === 0) filesToMarkDone.push(f);
          }
        }
        if (host.reviewerIssueOpen && host.failedTestFilesTurn.size === 0) {
          host.reviewerIssueOpen = false;
        }
        if (
          ranBroadSuite &&
          host.failedTestFilesTurn.size === 0 &&
          !host.reviewerIssueOpen &&
          host.taskState?.files
        ) {
          const markedRel = new Set(filesToMarkDone.map((p) => host.relPlanKey(p)));
          const planEntriesBroad = parseCanonicalPlanFiles(host.taskState.files, getCwd());
          const planBaseCounts = new Map<string, number>();
          for (const pe of planEntriesBroad) {
            const b = pe.key.split("/").pop() || "";
            if (b) planBaseCounts.set(b, (planBaseCounts.get(b) ?? 0) + 1);
          }
          for (const pe of planEntriesBroad) {
            if (pe.status !== "created" && pe.status !== "edited") continue;
            if (isProtectedUi(pe.key)) continue;
            if (host.isScriptFileKey(pe.key) && !wasExecutedAndPassed(pe.key)) continue;
            if (!ranFullRunner && host.isTestFileKey(pe.key) && !wasExecutedAndPassed(pe.key)) continue;
            if (hasFailedKey(pe.key)) continue;
            if (!markedRel.has(pe.key)) {
              filesToMarkDone.push(pe.path);
              markedRel.add(pe.key);
            }
            for (const [sp] of host.sessionFiles.entries()) {
              if (matchesPlanEntry(pe.key, host.relPlanKey(sp), planBaseCounts)) {
                host.verifiedFiles.add(sp);
              }
            }
            host.verifiedFiles.add(normPath(path.resolve(getCwd(), pe.path)));
          }
        }
        let clearedOpenIssue = false;
        if (
          host.taskState &&
          host.failedTestFilesTurn.size === 0 &&
          !host.reviewerIssueOpen &&
          /^(?:Tests failed:|Verification failed\b|pytest\b)/i.test(host.taskState.openIssue || "")
        ) {
          host.taskState.openIssue = "";
          clearedOpenIssue = true;
        }
        const markedAnyDone = filesToMarkDone.length > 0 ? host.updateTaskFileStatuses(filesToMarkDone, "done") : false;
        if (markedAnyDone) {
          host.ui.toolStatus("plan: verified files auto-marked done");
        }
        let updatedUiStep = false;
        if (uiE2EPending && host.taskState && host.failedTestFilesTurn.size === 0) {
          const uiStep =
            detectedUi.surface === "desktop-gui"
              ? `Run live GUI automation test on ${detectedUi.entryFile}`
              : `Run live Web UI automation test on ${detectedUi.entryFile}`;
          if (host.taskState.nextStep !== uiStep) {
            host.taskState.nextStep = uiStep;
            updatedUiStep = true;
          }
        }
        if ((clearedOpenIssue && !markedAnyDone) || updatedUiStep) {
          if (host.taskState) host.ui.taskPlanUpdated?.({ ...host.taskState });
        }
        if (!isNarrowSingleTest) {
          const grant = guards.greenGrant(host.cfg.maxIterations);
          if (grant.applied > 0) {
            host.ui.warn(`⚠ red→green: iteration budget extended by +${grant.applied} rounds (adaptive, cap +50%)`);
          }
        }
        try { markVerdict(getCwd(), "green"); } catch { /* ledger best-effort */ }
      } else if (touched.length > 0) {
        host.editsAfterLastGreen += touched.length;
      }
    }
    if (!roundHasFailure && !wasUiSatisfied && uiSatisfiedNow && detectedUi.surface !== "none") {
      verifiedGreenThisRound = true;
      verifiedExecutionSuccess = true;
      host.verifiedExecutionTurn = true;
      pendingVerification = false;
      hadPriorFailure = false;
      lastRoundHadError = false;
      uiVerifyNudges = 0;
      host.lastGreenVerificationStep = host.roundCounter;
      host.editsAfterLastGreen = 0;
      host.reflectionPending = false;
      host.thinkingPolicy.onVerificationGreen();
      guards.liftFreezes();
      if (host.failedTestFilesTurn.size === 0 && !host.reviewerIssueOpen) {
        const uiDonePaths: string[] = [...host.filesWrittenTurn];
        for (const f of host.filesWrittenTurn) host.verifiedFiles.add(f);
        if (host.taskState?.files) {
          const uiDoneRel = new Set(uiDonePaths.map((p) => host.relPlanKey(p)));
          const planEntriesUi = parseCanonicalPlanFiles(host.taskState.files, getCwd());
          const planBaseCountsUi = new Map<string, number>();
          for (const pe of planEntriesUi) {
            const b = pe.key.split("/").pop() || "";
            if (b) planBaseCountsUi.set(b, (planBaseCountsUi.get(b) ?? 0) + 1);
          }
          for (const pe of planEntriesUi) {
            if (pe.status !== "created" && pe.status !== "edited") continue;
            if (host.isScriptFileKey(pe.key) || host.isTestFileKey(pe.key)) continue;
            if (!uiDoneRel.has(pe.key)) {
              uiDonePaths.push(pe.path);
              uiDoneRel.add(pe.key);
            }
            for (const [sp] of host.sessionFiles.entries()) {
              if (matchesPlanEntry(pe.key, host.relPlanKey(sp), planBaseCountsUi)) {
                host.verifiedFiles.add(sp);
              }
            }
            host.verifiedFiles.add(normPath(path.resolve(getCwd(), pe.path)));
          }
        }
        host.markTaskFilesDone(uiDonePaths);
      }
      host.ui.toolStatus(`verify: live ${detectedUi.surface} E2E passed`);
    }
    host.thinkingPolicy.observeAdaptiveRound(host.provider, {
      adaptiveOn: host.adaptiveOn,
      executedTools: toolsExecuted,
      roundHasFailure,
      verifiedGreen: verifiedGreenThisRound,
    });
    const ranVerifyThisRound = roundCalls.some((c) => isVerifyToolCall(c));
    const allBlockedDupOrNoop =
      roundOutputs.length > 0 &&
      roundOutputs.every((o) => isDupAlreadySucceededOutput(o) || o.includes("PLAN NO-OP:") || o.includes("PLAN LOOP BLOCKED"));
    // Deep RCA #5: detect repeated identical blocked/echo rounds when tool
    // calls ride along (EchoBreaker already owns tool-free plain-text rounds)
    // and break the fixed-point attractor model-agnostically by re-enabling
    // thinking + temporary temperature nudge.
    if (toolsExecuted) {
      const proseNorm = visible.replace(/\s+/g, " ").trim().toLowerCase();
      const isVerbatimProseRepeat =
        proseNorm.length >= 40 &&
        proseNorm === lastRoundProseNorm &&
        touched.length === 0 &&
        !verifiedGreenThisRound;
      if (allBlockedDupOrNoop || isVerbatimProseRepeat) {
        dupOrEchoLoopStreak++;
        if (dupOrEchoLoopStreak === 2) {
          host.thinkingPolicy.grantDiagnosticRound();
          host.provider.setTemperatureForNextRequest?.(0.55);
          host.pushToolResult(
            "protocol",
            harnessNotice(
              "loop break",
              "You repeated the exact same response or an already-blocked tool call in consecutive rounds without changing state. " +
                "STOP repeating that call or paragraph. Inspect the failing output freshly and execute ONE DIFFERENT concrete action (edit code, run a new diagnostic probe, or run tests).",
            ),
          );
          host.ui.warn("⚠ repeated identical blocked/echo round (2×) — re-enabling thinking & breaking loop");
        } else if (dupOrEchoLoopStreak >= 4) {
          // Deep RCA Phase 3B: reality-aware outcome (mirrors lockCollapsed /
          // lockStalled) — if all tests, live UI verification, and static
          // checks ALREADY passed on disk with 0 edits since, stopping a
          // post-verification repeat loop must NOT falsely brand the project
          // "unverified".
          const hasComputerExit = host.tools.has("computer_window");
          const hasBrowserExit = host.tools.has("browser_navigate");
          const uiOkForExit =
            detectedUi.surface === "none" ||
            host.uiGate.isSatisfied(detectedUi.surface, hasComputerExit, hasBrowserExit);
          const greenOnDiskForExit =
            host.lastGreenVerificationStep >= 0 &&
            host.editsAfterLastGreen === 0 &&
            host.failedTestFilesTurn.size === 0 &&
            uiOkForExit;
          if (greenOnDiskForExit) {
            const staticIssues =
              host.filesWrittenTurn.size >= 2
                ? await checkMutatedFilesStaticHealth(host.filesWrittenTurn, getCwd(), {
                    detectPython: (c) => detectPython(c),
                    hasRuff: async () => false,
                  })
                : [];
            if (staticIssues.length === 0) {
              host.ui.warn(
                "⚠ repeated identical blocked/echo round 4× — stopped, but work was VERIFIED GREEN on disk (all tests & live verification passed with no edits since). Reported as completed.",
              );
              host.turnOutcome = "completed";
              return;
            }
          }
          host.ui.warn("⚠ repeated identical blocked/echo round 4× — loop stopped.");
          host.turnOutcome = "unverified";
          return;
        }
      } else {
        const isRedundantPostGreenVerify =
          ranVerifyThisRound &&
          touched.length === 0 &&
          host.lastGreenVerificationStep >= 0 &&
          host.editsAfterLastGreen === 0 &&
          host.failedTestFilesTurn.size === 0;
        if (
          touched.length > 0 ||
          (verifiedGreenThisRound && !isRedundantPostGreenVerify) ||
          (ranVerifyThisRound && !allBlockedDupOrNoop && !isRedundantPostGreenVerify)
        ) {
          dupOrEchoLoopStreak = 0;
        }
      }
      if (proseNorm.length >= 40) lastRoundProseNorm = proseNorm;
    }
    // Package 22 Phase A + Deep RCA #2 (Red-Phase Thinking Suppression):
    // Grant 1 diagnostic round with thinking ENABLED per distinct error fingerprint,
    // refresh periodically so long bugs never starve thinking, and immediately
    // re-enable on fresh diagnostic probe outputs (`pyrun`), persistent-failure
    // feedback, or anti-loop recovery.
    if (host.supervisorGuards && host.mode !== "plan") {
      const redErrorFp = redVerifyThisRound ? extractErrorFingerprint(roundOutputs) : "";
      const ranDiagnosticProbe = roundCalls.some(
        (c, i) =>
          c.name === "pyrun" &&
          roundOutputs[i] !== undefined &&
          !isDupAlreadySucceededOutput(roundOutputs[i]) &&
          !roundOutputs[i].includes("REFLECTION GATE"),
      );
      const hasBrowserWarningRed = roundOutputs.some(
        (o) => typeof o === "string" && /^\s*WARNING:/im.test(o),
      );
      host.thinkingPolicy.observeRedPhaseRound(host.provider, {
        redVerify: redVerifyThisRound,
        verifiedGreen: verifiedGreenThisRound && host.failedTestFilesTurn.size === 0,
        errorFingerprint: redErrorFp,
        rethinkRequested: persistentFiredThisRound || ranDiagnosticProbe || hasBrowserWarningRed || dupOrEchoLoopStreak === 2,
      });
    }
    const roundHasSyntaxError = roundOutputs.some((o) => o.includes("syntax check FAILED"));
    const roundIsOverwriteOnly =
      roundOutputs.length > 0 && roundOutputs.every((o) => /^Overwrote\s/.test(o));
    const roundIsPureCreate =
      roundOutputs.length > 0 && roundOutputs.every((o) => /^(?:Created|Appended to)\s/.test(o));
    // SpaceX Session RCA Fix: clean, error-free progressive file expansion edits
    // (+200+ chars net growth with zero failures and zero red tests) are initial
    // scaffolding, NOT failing debug churn — never fire false ChurnBreaker /
    // Reflection Gate on healthy multi-chunk file construction.
    const roundIsCleanProgressiveBuild =
      !roundHasFailure &&
      !roundHasSyntaxError &&
      !roundIsOverwriteOnly &&
      host.failedTestFilesTurn.size === 0 &&
      !redVerifyThisRound &&
      roundCalls.length > 0 &&
      roundCalls.every((c, i) => {
        if (c.name !== "edit") return false;
        const oldLen = typeof c.args.oldString === "string" ? c.args.oldString.length : 0;
        const newLen = typeof c.args.newString === "string" ? c.args.newString.length : 0;
        return /^Edited\s/.test(roundOutputs[i] ?? "") && newLen >= oldLen + 200;
      });
    const isChurnRound =
      !roundIsPureCreate &&
      !roundIsCleanProgressiveBuild &&
      (roundHasFailure || roundHasSyntaxError || hadPriorFailure || roundIsOverwriteOnly);
    // Package 14 Phase C (Early Verification Nudge): when tests are red
    // (hadPriorFailure) and the model stacks 2 consecutive real edit rounds
    // without running a test in between, inject a lightweight verification tip.
    {
      if (verifiedGreenThisRound || ranVerifyThisRound) {
        unverifiedEditStreak = 0;
      } else if (touched.length > 0 && hadPriorFailure) {
        unverifiedEditStreak++;
        if (unverifiedEditStreak === 2 && !host.reflectionPending) {
          host.pushToolResult(
            "protocol",
            "[tip: 2 consecutive unverified edits while tests are failing — run a targeted test check (e.g. pytest -x) now before stacking another edit.]",
          );
        }
      }
    }
    // A1-2 — edit-churn circuit breaker (ChurnBreaker, agent/guards.ts):
    // pause the churn at 3 same-file failures, strategy-redirect at 6.
    // Only a REAL passing verification (verifiedGreenThisRound) resets churn —
    // ad-hoc `python -c "print(...)"` diagnostic prints returning exit 0 must
    // NOT erase the churn streak while tests remain red (RCA 23/11).
    let fileFrozenThisRound = false;
    {
      const verdict = guards.churn.observe(verifiedGreenThisRound, touched, isChurnRound);
      if (verdict.crossFileRedirect && !host.reflectionPending) {
        // T5: the whack-a-mole crossed files — same-file tracking was blind
        // to it (8-round ImportError chain, session 06/11). Diagnostic-first
        // feedback in BOTH modes (advisory, never a stop).
        // Package 10 (80m session RCA R064): skip when reflectionPending is
        // already armed so we never inject competing "Run bash NOW" vs
        // "Reply plain-text REFLECTION" directives in the same round.
        host.pushToolResult("protocol", CROSS_FILE_CHURN_FEEDBACK);
        host.ui.warn("⚠ 5 consecutive edit rounds without a passing verification (across files) — diagnostic-first feedback sent");
      }
      if (verdict.pauseNoteFile) {
        if (host.reflectionPending) {
          // Reflection gate is already armed — do not inject a conflicting
          // CHURN_PAUSE directive alongside REFLECTION GATE.
          host.ui.warn("⚠ " + guards.churn.count + " consecutive failed rounds on " + verdict.pauseNoteFile + " — reflection gate already active");
        } else {
          host.pushToolResult("protocol", CHURN_PAUSE(verdict.pauseNoteFile) + "\n" + REFLECTION_REQUIRED);
          host.ui.warn("⚠ " + guards.churn.count + " consecutive failed rounds on " + verdict.pauseNoteFile + " — diagnostic-first feedback sent");
          // Arm on the one-shot per-file pause whenever the edit round is part
          // of an active failure/red-test streak (roundHasFailure OR hadPriorFailure),
          // so syntactically-valid blind edits while tests stay red also trigger
          // a real reflection instead of slipping past with reflections=0 (RCA 23/11).
          if (!identicalRepeat && (roundHasFailure || hadPriorFailure)) host.armReflection();
        }
      }
      if (verdict.redirectFile) {
        // R5 (session RCA 10/11): ONE redirect did not stop the live session —
        // it kept blind-rewriting the same file for 30+ rounds. A SECOND
        // 6-fail redirect on the same file freezes it: write/edit is blocked
        // until a green verification proves the current state. The freeze
        // transition lives in RoundGuards (1c); run() emits the warns.
        const freezeEvent = guards.churnRedirect(verdict.redirectFile);
        if (freezeEvent === "freeze") {
          fileFrozenThisRound = true;
          host.ui.warn(
            `⚠ ${verdict.redirectFile} frozen: 2× churn redirect without a passing verification — edits blocked until a diagnostic passes`,
          );
        }
        if (host.supervisorGuards) {
          host.history.push({
            role: "user",
            content: `[system harness notice: automated guard, NOT user text] [strategy redirect] Editing "${verdict.redirectFile}" in small increments has failed 6 times without passing tests. ` +
              `DO NOT guess file contents. Run 'read' on "${verdict.redirectFile}" to inspect the exact lines and indentation. ` +
              `CRITICAL: Preserve ALL existing classes, methods, and algorithms — do NOT discard or stub out required functionality.` + langTail(host.history),
          });
          host.ui.warn(
            `⚠ 6 consecutive failed edit rounds on ${verdict.redirectFile} — directed to read and preserve architecture`,
          );
          // DEEP DIVE (final audit P2): the bare `continue` skipped the ENTIRE
          // post-round bookkeeping (cmdLoop.observe / hangGuard.observe /
          // reconcileVerificationSuccess) — a hung bash in a churn-redirect
          // round never advanced its streak (same class as the P1-10 fix on
          // the duplicate-round continue). When tools executed, fall through
          // to the bookkeeping block below (it ends in its own `continue`);
          // with no executed tools there is nothing to observe — continue now.
          // The non-supervisor HARD STOP below must stay unreachable from
          // this branch — falling into it branded every redirect "stopped".
          if (!toolsExecuted) continue;
        } else {
          host.ui.warn("⚠ 6 consecutive failed rounds on the same file — stopped. Run a manual diagnostic or clarify the task.");
          host.lockCollapsed();
          return;
        }
      }
    }

    // END-OF-TURN RULE: the turn ends ONLY when this round contained no
    // executed tool call at all (a real tool-free reply). Any executed tool
    // feeds its <mresult> back and the model CONTINUES automatically —
    // the user must never have to write "continue" between steps.
    if (toolsExecuted) {
      // STRUCTURED REFLECTION WITH DIAGNOSTIC TOOL (RCA 2026-11-23):
      // REFLECTION_REQUIRED explicitly tells the model "Reads and bash
      // diagnostics stay allowed — ground the analysis in their real output."
      // Previously only plain-text rounds (roundCalls.length === 0) or inline
      // write/edit opened the gate, trapping any model that wrote a complete
      // REFLECTION: alongside a read/bash call in a permanent edit-block loop.
      if (reflectionWasPendingAtRoundStart && host.reflectionPending && isReflectionDeposit(visible)) {
        host.reflectionPending = false;
        host.reflectionBlocks = 0;
        host.ui.warn("✓ reflection deposit accepted — write/edit gate open");
      }
      malformedGuard.noteValid(); // valid protocol → reset the safety cap + same-body tracker
      // Deep RCA #3: only substantive work (a real file mutation or verification
      // run) resets advisoryGuard / echoBreaker — passive read/grep/plan or
      // dup-blocked rounds must NOT reset the redirect budget back to 0/2.
      const substantiveProgress =
        touched.length > 0 ||
        verifiedGreenThisRound ||
        (ranVerifyThisRound && !allBlockedDupOrNoop);
      if (substantiveProgress) {
        advisoryGuard.noteProgress();
        echoBreaker.reset();
        intentRecoveryNudges = 0;
      }
      // Deep RCA Phase 3: Explicit Agent Lifecycle Phase FSM coordination
      // (Fresh-Context Diagnostic Subagent on prolonged same-error/freeze +
      //  READY_TO_DELIVER post-verification victory-lap breaker).
      if (host.supervisorGuards && host.mode !== "plan") {
        const hasComputerToolFsm = host.tools.has("computer_window");
        const hasBrowserToolFsm = host.tools.has("browser_navigate");
        const uiSatisfiedFsm =
          detectedUi.surface === "none" ||
          host.uiGate.isSatisfied(detectedUi.surface, hasComputerToolFsm, hasBrowserToolFsm);
        const subModeFsm = host.cfg.subagents?.mode ?? "explorer";
        const reviewPendingFsm =
          (subModeFsm === "sequential" || subModeFsm === "parallel") &&
          !reviewCalledThisTurn &&
          host.filesWrittenTurn.size >= 2;
        if (touched.length > 0 || redVerifyThisRound || !uiSatisfiedFsm) {
          postReadyUiRounds = 0;
        }
        const isPostReadyInteractiveUi =
          !allBlockedDupOrNoop &&
          roundCalls.some(
            (c) =>
              /^browser_(?:navigate|snapshot|click|type|assert|key|scroll)$/.test(c.name) ||
              /^computer_(?:click|type|key)$/.test(c.name),
          );
        if (isPostReadyInteractiveUi && host.phaseFsm.currentPhase === "READY_TO_DELIVER") {
          postReadyUiRounds++;
        }
        const isWrapUpAction =
          !allBlockedDupOrNoop &&
          (roundCalls.some(
            (c) =>
              (c.name === "computer_window" && c.args?.action === "close") ||
              c.name === "review" ||
              (c.name === "bash" && /\b(?:del|rm|taskkill)\b/i.test(String(c.args?.command || ""))),
          ) ||
            (isPostReadyInteractiveUi && postReadyUiRounds <= 6));
        const isCleanGreenOnDisk =
          !roundHasFailure &&
          host.lastGreenVerificationStep >= 0 &&
          host.editsAfterLastGreen === 0 &&
          host.failedTestFilesTurn.size === 0;
        const fsmErrorFp = redVerifyThisRound ? extractErrorFingerprint(roundOutputs) : "";
        const phaseVerdict = host.phaseFsm.observeRound({
          touchedCount: touched.length,
          ranVerify: ranVerifyThisRound,
          verifiedGreen: verifiedGreenThisRound,
          redVerify: redVerifyThisRound,
          errorFingerprint: fsmErrorFp,
          hasMutatedFiles: host.filesWrittenTurn.size > 0,
          isCleanGreenOnDisk,
          hasOpenFailedTests: host.failedTestFilesTurn.size > 0,
          hasUiSurface: detectedUi.surface !== "none",
          uiSatisfied: uiSatisfiedFsm,
          reviewPending: reviewPendingFsm,
          isWrapUpAction,
          fileFrozenThisRound,
        });
        if (phaseVerdict.triggerFreshDiagnose) {
          const failureBlob =
            roundOutputs.filter((o) => outputFailed(o)).join("\n\n") ||
            host.turnFailedBashOutputs.slice(-1)[0] ||
            "";
          const freshDiag = await runFreshContextDiagnosis({
            provider: host.provider,
            cwd: getCwd(),
            errorFingerprint: fsmErrorFp || host.phaseFsm.debugState.lastErrorFp,
            failureOutput: failureBlob,
            candidateFiles: [...host.filesWrittenTurn],
            recentFailures: host.recentFailureDigest(5),
            signal,
          });
          if (freshDiag) {
            host.pushToolResult("protocol", freshDiag);
            host.thinkingPolicy.grantDiagnosticRound();
            if (fileFrozenThisRound) guards.liftFreezes();
            host.ui.warn("🔬 fresh-context diagnostic subagent completed — root cause injected");
          }
        }
        if (phaseVerdict.nudgeDeliver) {
          host.pushToolResult("protocol", READY_TO_DELIVER_FEEDBACK);
          host.ui.warn("✓ all tests & live verification passed — directed to deliver final summary");
        }
        if (phaseVerdict.forceCompleteReady) {
          const staticIssues =
            host.filesWrittenTurn.size >= 2
              ? await checkMutatedFilesStaticHealth(host.filesWrittenTurn, getCwd(), {
                  detectPython: (c) => detectPython(c),
                  hasRuff: async () => false,
                })
              : [];
          if (staticIssues.length === 0) {
            host.turnOutcome = "completed";
            host.ui.warn(
              "✓ all tests & verification already passed on disk — concluded after redundant post-green rounds.",
            );
            return;
          }
        }
      }
      lengthStreak = 0;         // the model produced work → not generation-starved
      // DEEP AUDIT P2-11: the empty-nudge budgets used to be turn-wide — two
      // TRANSIENT empty rounds anywhere permanently exhausted them, so one
      // more transient empty at round 40 ended a healthy task. Real tool
      // progress re-arms both (the hard behavior caps above still bound abuse).
      emptyNudges = 0;
      unverifiedConcludeNudges = 0;
      // RE-ARM the refusal challenge budget on GENUINE progress (radical:
      // live 30/10 03:39 — the micro-step walk SUCCEEDED, but the budget
      // stayed 2/2, so one late refusal killed a nearly-done task). A hard
      // total cap (4/turn) still bounds pathological refusal loops.
      refusalGuard.noteProgress();

      // Phase 2: the broadest (bookkeeping) failure dialect — evidence.ts
      // Exclude redundancy-blocked repeats of already-succeeded calls so they
      // never flip `lastRoundHadError` / `hadPriorFailure` or feed `cmdLoop`
      // as if a passing test had failed (live CAL RCA 2026-11-26).
      const effectiveRoundOutputs = roundOutputs.filter(
        (o) => !isDupAlreadySucceededOutput(o) && !(o && o.includes("was CUT OFF mid-string by the output token ceiling")),
      );
      const currentRoundFailed = currentRoundFailedSig(effectiveRoundOutputs);

      // Phase 1d: the failure-state reconciliation moved VERBATIM to
      // agent/verification-ledger.ts (pure function, snapshot in/out —
      // every other use of these locals in run() is untouched).
      const priorCodeFailureActive: boolean = hadPriorFailure && !uiOnlyFailureActive;
      const vstate: VerificationState = { lastRoundHadError, hadPriorFailure, pendingVerification };
      reconcileRoundOutcome(vstate, { roundCalls, roundOutputs: effectiveRoundOutputs, currentRoundFailed });
      lastRoundHadError = vstate.lastRoundHadError;
      hadPriorFailure = vstate.hadPriorFailure;
      pendingVerification = vstate.pendingVerification;
      // Package 13 Phase B: distinguish browser_*/computer_* UI tool failures
      // from code/test failures so a CDP/UI failure routes to uiGate instead
      // of Advisory Mode, and clears cleanly once live UI verification passes.
      if (currentRoundFailed) {
        const failingCalls = roundCalls.filter((_, i) => {
          const o = roundOutputs[i];
          return o !== undefined && !isDupAlreadySucceededOutput(o) && currentRoundFailedSig([o]);
        });
        const onlyUiToolsFailed =
          failingCalls.length > 0 &&
          failingCalls.every((c) => c.name.startsWith("browser_") || c.name.startsWith("computer_"));
        lastRoundErrorWasUiTool = onlyUiToolsFailed;
        uiOnlyFailureActive = onlyUiToolsFailed && !priorCodeFailureActive;
      } else if (uiOnlyFailureActive && detectedUi.surface !== "none" && uiSatisfiedNow) {
        lastRoundHadError = false;
        hadPriorFailure = false;
        lastRoundErrorWasUiTool = false;
        uiOnlyFailureActive = false;
      } else if (!hadPriorFailure) {
        lastRoundErrorWasUiTool = false;
        uiOnlyFailureActive = false;
      }
      // mirror for execToolCall (phantom-polish lock exemption)
      host.lastRoundFailed = lastRoundHadError;

      // Detect and intercept duplicate failed bash commands (A1: extracted
      // to the tested CommandLoopGuard in agent/guards.ts — same verdicts,
      // plus the honesty fix: a loop-stop now sets turnOutcome instead of
      // reporting a false "completed").
      if (host.supervisorGuards) {
        const bashCalls = roundCalls
          .map((c, i) => ({ call: c, output: roundOutputs[i] }))
          .filter((x) => x.call.name === "bash" && x.output !== undefined && !isDupAlreadySucceededOutput(x.output));

        for (const { call, output } of bashCalls) {
          const verdict = host.cmdLoop.observe(String(call.args.command || ""), output);
          if (verdict.inject) {
            host.history.push({ role: "user", content: verdict.inject });
            if (verdict.warn) host.ui.warn(verdict.warn);
          }
          if (verdict.block) {
            if (verdict.warn) host.ui.warn(verdict.warn);
            host.lockCollapsed(); // a dead loop is NEVER "✔ completed" — unless the disk is verified green
            return;
          }
        }
      }

      // HANG-WATCH (A1): runs for EVERY bash output (environmental, not a
      // model behavior problem — no supervisorGuards gate). Consecutive
      // TOOL-TIMEOUT kills escalate: fast-fail cap → diagnosis → honest
      // environment-stalled stop (live 01/11: 6 hung commands + a spiral
      // of workaround attempts burned the whole session).
      {
        const bashOutputs = roundOutputs.filter(
          (o, i) => roundCalls[i]?.name === "bash" && o !== undefined,
        );
        for (const output of bashOutputs) {
          const hv = host.hangGuard.observe(output);
          // null when the guard reset (command worked) — clears the cap too
          host.pendingBashTimeoutCap = hv.slowTimeoutMs;
          // B3 — remember failed-command outputs; verified turns teach
          // AGENTS.md their deterministic hints at teardown
          if (/exit code: (?!0\b)/.test(output) && host.turnFailedBashOutputs.length < 12) {
            host.turnFailedBashOutputs.push(output);
          }
          if (hv.inject) {
            host.history.push({ role: "user", content: hv.inject });
            if (hv.warn) host.ui.warn(hv.warn);
          } else if (hv.warn) {
            host.ui.warn(hv.warn);
          }
          if (hv.stall) {
            host.turnOutcome = "environment-stalled"; // honest: the shell itself is stuck
            return;
          }
        }
      }

      // Did this round modify code (edit / write)? AGENTS.md is durable
      // MEMORY, not code — the model is encouraged to update it right
      // before the final summary (prompt.ts PROJECT MEMORY), and counting
      // that write as a code touch re-arms pendingVerification AFTER the
      // passing test run, forcing one more needless verify→summary cycle
      // (live 07/11: the session's actual last action was exactly this).
      const touchedCode =
        host.mode !== "plan" &&
        roundCalls.some(
          (c, i) =>
            (c.name === "edit" || c.name === "write") &&
            !currentRoundFailed &&
            !isBlockedMutationOutput(roundOutputs[i]) &&
            !/agents\.md$/i.test(String(c.args?.path ?? "")),
        );
      if (touchedCode) {
        host.cmdLoop.reset();
      }
      const reviewVerdict = classifyReviewRound(roundCalls, roundOutputs);
      if (reviewVerdict !== "none") {
        reviewCalledThisTurn = true;
        if (reviewVerdict === "issues") {
          reviewerIncompleteThisTurn = false;
          host.verification.onReviewerIssuesFound();
          hadPriorFailure = true;
          host.lastRoundFailed = true;
          if (host.taskState) {
            host.taskState.openIssue = "[Reviewer] Issues found — fix and re-verify";
            if (host.taskState.nextStep === "All planned files verified") {
              host.taskState.nextStep = "Address Reviewer findings";
            }
            host.ui.taskPlanUpdated?.({ ...host.taskState });
          }
        } else if (reviewVerdict === "incomplete") {
          reviewerIncompleteThisTurn = true;
          host.ui.warn("⚠ Reviewer did not produce a valid PASS/ISSUES verdict (REVIEW INCOMPLETE — not treated as PASS)");
        } else {
          reviewerIncompleteThisTurn = false;
          host.verification.onReviewerPass();
          if (host.taskState?.openIssue?.startsWith("[Reviewer]")) {
            host.taskState.openIssue = "";
            host.ui.taskPlanUpdated?.({ ...host.taskState });
          }
          const remainingAfterReview =
            guards.budget(host.cfg.maxIterations) + postReviewExtraRounds - (step + 1);
          if (
            host.supervisorGuards &&
            host.mode !== "plan" &&
            !budgetExtensionGranted &&
            !freeRound &&
            remainingAfterReview <= 2
          ) {
            budgetExtensionGranted = true;
            postReviewExtraRounds += 2;
            host.ui.warn(
              "ℹ Reviewer PASS near budget ceiling — granted +2 wrap-up iterations for final cleanup & summary",
            );
          }
        }
      }
      if (touchedCode && hadPriorFailure) {
        pendingVerification = true;
        verificationNudges = 0;
      }

      // Did this round run a verification command that succeeded?
      // Phase 1d: classification + carve-outs + state clears moved VERBATIM
      // to agent/verification-ledger.ts (snapshot in/out, branch parity).
      {
        const vres = reconcileVerificationSuccess(
          { lastRoundHadError, hadPriorFailure, pendingVerification },
          { roundCalls, roundOutputs, supervisorGuards: host.supervisorGuards },
        );
        pendingVerification = vres.cleared.pendingVerification;
        hadPriorFailure = vres.cleared.hadPriorFailure;
        lastRoundHadError = vres.cleared.lastRoundHadError;
        if (host.supervisorGuards && vres.success) {
          verifiedExecutionSuccess = true;
          host.verifiedExecutionTurn = true;
        }

        // Package 17 Phase C + Package 21 Phase C: once tests have passed
        // (verifiedExecutionSuccess), routine healthy browser UI rounds AND
        // pure post-GREEN `plan` rounds skip heavy <think> chains for the next
        // round; immediately re-enable full thinking on any tool error,
        // diagnostic/pytest round, or `[DOM HEALTH] ISSUES DETECTED`.
        host.thinkingPolicy.observePostGreenRoutine(host.provider, {
          supervisorGuards: host.supervisorGuards,
          inPlanMode: host.mode === "plan",
          verifiedExecutionSuccess,
          roundCalls,
          roundOutputs,
          roundHasFailure,
        });

        // READ-SPIRAL GUARD (non-blocking advisory, 2026-11-25): nudges the
        // model out of prolonged read/grep spirals or post-green over-reading.
        if (host.supervisorGuards) {
          const sv = guards.readSpiral.observe({
            toolNames: roundCalls.map((c) => c.name),
            touchedCode,
            verifiedGreen: Boolean(vres.success || verifiedGreenThisRound),
            verifiedFailed: Boolean(redVerifyThisRound || roundHasFailure),
            inPlanMode: host.mode === "plan",
          });
          if (sv.inject) {
            host.history.push({ role: "user", content: sv.inject });
            if (sv.warn) host.ui.warn(sv.warn);
          }
        }
      }

      // Package 15 Phase C (Main Loop Budget Pacing): one-shot warning when
      // exactly 6 tool iterations remain so the model wraps up checks, runs
      // review if needed, and delivers its final summary before max-iterations.
      if (
        host.supervisorGuards &&
        host.mode !== "plan" &&
        !budgetWarningSent &&
        !freeRound &&
        guards.budget(host.cfg.maxIterations) - (step + 1) === 6
      ) {
        budgetWarningSent = true;
        host.history.push({
          role: "user",
          content:
            "[BUDGET WARNING: 6 tool iterations remaining — wrap up remaining checks, run review if needed, and deliver your final summary.]" +
            langTail(host.history),
        });
        host.ui.warn("⚠ 6 tool iterations remaining — budget pacing warning sent");
      }

      continue;
    }
    if (!visible && !looksLikeMalformedToolCall(text) && failedBlocks.length === 0) {
      // TEL-DUMP feedback (live-probed r3): the model ATTEMPTED a tool call
      // inside the reasoning channel but the payload is unliftable (pure
      // python source after `to=python code<|message|>import …`). Targeted
      // protocol feedback — NOT the generic "empty response" nudge — so the
      // model re-emits the call in the exact <mtool> JSON format.
      if (
        host.harmonyFamily &&
        nativeCalls.length === 0 &&
        calls.length === 0 &&
        /to\s*=\s*[A-Za-z_]/.test(reasoningText) &&
        /<\|message\|>/.test(reasoningText)
      ) {
        // A1-5 — MalformedGuard (tel-dump site): quote the leaked shape back
        const mv = malformedGuard.observeTelDump(reasoningText);
        if (mv.inject) host.pushToolResult("protocol", mv.inject);
        if (mv.warn) host.ui.warn(mv.warn);
        if (mv.rescueRequested) {
          // ROADMAP 2.4: cloud rescue before the honest give-up; a fresh streak
          // gives the post-rescue rounds a fair chance.
          const telRescue = await host.tryCloudRescue("4 consecutive unparsable tool attempts in the reasoning channel");
          if (telRescue) { malformedGuard.rescueRecovered(); continue; }
          host.ui.warn("⚠ 4 consecutive unparsable tool attempts — stopped.");
          host.lockCollapsed();
          return;
        }
        continue;
      }
      // GENERATION-CUT AUTO-RETRY (deep RCA, session 29/10 21:0x: three
      // empty rounds killed a healthy task — the reasoning channel consumed
      // the ENTIRE generation budget and Kobold cut it at finish_reason
      // "length" mid-word ("We'll als"), producing no content, no tool
      // calls). This is NOT a dead end: every loop retry grants a FRESH
      // generation budget, so auto-rotate instead of burning the empty-
      // nudge budget and killing the turn. Bounded consecutive streak.
      if (choice?.finishReason === "length" && nativeCalls.length === 0 && calls.length === 0 && collect.length === 0) {
        host.probeGenerationCap(); // once: measure the server's real cap
        lengthStreak++;
        turnLengthCuts++;
        if (lengthStreak >= 5) {
          host.ui.warn("⚠ generation cap cut the analysis 5 rounds in a row — stopped. Raise Max generation in Settings (or Max Length in Kobold).");
          host.turnOutcome = "empty-response";
          return;
        }
        // TEXT-PROTOCOL / NON-HARMONY path (session RCA 06/11 + 23/11 + 30/11):
        // Escalating thinking suppression prevents 4×50s ping-pong loops on
        // local hybrid-thinking models (Qwen3/3.6) that ignore reasoning_effort:
        //   cut #1 → 1 suppressed retry round (fast unblock)
        //   cut #2 → 4 suppressed rounds + compact failure digest (prevents
        //            amnesia repeats like re-testing a broken DLL library)
        //   cut #3+ → sticky until a green verification or turn end.
        if (!host.harmonyModel && lengthStreak <= 2) {
          const capDec = host.thinkingPolicy.onGenerationCapCut(host.provider, turnLengthCuts, lengthStreak);
          if (capDec.injectDigestNotice) {
            const tail = host.history[host.history.length - 1];
            if (tail?.role === "user" && tail.content.includes("[thinking-cap recovery]")) {
              host.history.pop();
            }
            const digest = host.recentFailureDigest(3);
            const digestBlock = digest.length
              ? "\nAlready-observed failures (do NOT repeat disproved approaches):\n- " + digest.join("\n- ")
              : "";
            host.pushToolResult(
              "protocol",
              harnessNotice(
                "thinking-cap recovery",
                `Your reasoning exceeded the generation cap (cut #${turnLengthCuts} this turn), so thinking is now disabled so your tool call ships cleanly. Issue ONE concrete tool call immediately based on the verified facts in this session.${digestBlock}`,
              ),
            );
          }
          host.ui.warn(`⚠ generation cap cut the analysis${capDec.warnDetail}`);
          continue;
        }
        if (lengthStreak > 2 && host.history[host.history.length - 1]?.content.includes("[generation budget exhausted]")) {
          host.history.pop();
        }
        host.pushToolResult("protocol",
          "[generation budget exhausted] Your analysis channel consumed the ENTIRE generation budget and was CUT mid-sentence — no tool call, no text reached the user. " +
          "The task state is UNCHANGED. On your next reply: issue the tool call IMMEDIATELY, keep analysis to ONE short sentence at most, and ACT — do not re-analyze what is already known.",
        );
        if (lengthStreak <= 2)
          host.ui.warn(`⚠ generation cap cut the analysis (round ${lengthStreak}/5) — auto-rotated with a fresh budget`);
        continue;
      }
      // HARMONY path: an empty round usually means the hidden analysis
      // channel consumed the whole token budget before acting. Nudge the
      // model to act NOW instead of ending the turn (bounded, like malform).
      if (host.supervisorGuards && nativeCalls.length === 0 && emptyNudges < 2) {
        emptyNudges++;
        // QUESTION-AWARE nudge (live [62]/[69]): the user asked a direct
        // question ("ايه المشكله؟") and got silence twice — the generic
        // "next tool call" nudge steamrolls an answer the user is OWED.
        const lastUser = lastRealUserText(host.history);
        const activeReqClip = lastUser ? lastUser.replace(/\s+/g, " ").trim().slice(0, 220) : "";
        const activeReqLine = activeReqClip ? ` Active user request: "${activeReqClip}".` : "";
        const askedQuestion = /[?\u061F]\s*$/.test(lastUser);
        host.history.push({
          role: "user",
          content: askedQuestion
            ? "[system harness notice: automated guard, NOT user text] [answer required] The user asked you a DIRECT QUESTION and your previous response was EMPTY." +
              activeReqLine +
              " Reply NOW in plain text (no tool calls) — answer the question clearly and briefly: " +
              "what is the current status, what worked, what failed, what you will do next. The user is waiting for THIS answer."
            : "[system harness notice: automated guard, NOT user text] [continuation nudge] Your previous response produced NOTHING usable (no tool calls, no final text)." +
              activeReqLine +
              " Focus ONLY on this latest request — do NOT assume a prior completed turn satisfies it. " +
              "If the next step involves a LARGE file, DO NOT write it in one giant call: write the first ~40 lines, then extend the file with small edit calls appending ~40 lines each (oldString = the EXACT current last line of the file). " +
              (turnToolCalls === 0
                ? "NO tool call has produced an actual result for this request yet. Writing prose is FORBIDDEN right now — respond with a REAL tool call (read/write/edit/bash/computer_*) that performs the next concrete step. Do not repeat the analysis."
                : "Continue the NEXT concrete step of the task with a REAL tool call in this response. Do not repeat the analysis.") + langTail(host.history),
        });
        host.ui.warn(
          askedQuestion
            ? "⚠ empty reply to a direct question — answer-only nudge sent (" + emptyNudges + "/2)"
            : "⚠ empty model reply (analysis consumed the budget) — continuation nudge sent (" + emptyNudges + "/2)",
        );
        freeRound = true; // R3: a nudge is a harness retry — no budget burn
        continue;
      }
      // ROADMAP 2.4: last resort before the honest give-up — one cloud advice
      const rescueAdvice = await host.tryCloudRescue(
        "empty model replies exhausted the nudge budget (2 continuation nudges sent — no tool calls, no text either time)",
      );
      if (rescueAdvice) continue;
      host.ui.warn("Model returned an empty response. Try again, or check the model in canagent.config.json.");
      host.turnOutcome = "empty-response";
      return;
    }
    // The model tried to call a tool but botched the syntax (NO valid block
    // executed this round) — first check if the server actually cut off the
    // tool call at finish_reason="length" (Deep RCA 22/11: do NOT blame
    // "malformed protocol" when the real cause is maxTokens truncation!).
    if (looksLikeMalformedToolCall(text) || failedBlocks.length > 0) {
      // Even if the trailing tool block had a JSON typo, a complete REFLECTION:
      // written above it still satisfies the analysis requirement.
      if (reflectionWasPendingAtRoundStart && host.reflectionPending && isReflectionDeposit(visible)) {
        host.reflectionPending = false;
        host.ui.warn("✓ reflection deposit accepted — write/edit gate open");
      }
      if (choice?.finishReason === "length" && /<mtool\b/i.test(text) && !/<\/mtool>\s*$/i.test(text.trim())) {
        truncatedCallStreak++;
        const capNote = host.cfg.maxTokens ? ` (maxTokens=${host.cfg.maxTokens})` : "";
        const sizeKb = Math.round(text.length / 100) / 10;
        if (truncatedCallStreak >= 4) {
          host.ui.warn(
            `⚠ ${truncatedCallStreak} consecutive tool calls truncated by maxTokens${capNote} — stopped. Split the task or raise Max generation in Settings.`,
          );
          host.lockCollapsed();
          return;
        }
        host.pushToolResult(
          "protocol",
          `ERROR: your tool call (${sizeKb}k chars) was CUT OFF mid-output by the generation token limit${capNote} (finish_reason=length) before </mtool> was reached — your syntax was NOT the problem, the payload was simply too large.\n` +
            "SPLIT the work immediately:\n" +
            "1. For web/multi-part projects, create SEPARATE focused files (e.g. styles.css, app.js, index.html) instead of one huge file.\n" +
            '2. For any single file > ~100 lines, write ONLY the first ~80-100 lines with write, then append remaining chunks using write with "append": true.\n' +
            "3. Keep EVERY tool call under ~3,500 characters (~100 lines). Never wrap a giant file inside a generator script.",
        );
        host.ui.warn(`⚠ tool call (${sizeKb}k chars) truncated by maxTokens${capNote} — asked model to split`);
        continue;
      }
      // A1-5 — MalformedGuard (broken-block site): total cap, identical-body
      // structural feedback, junk store, and the shared streak live there.
      const mv = malformedGuard.observeBroken(failedBlocks, text, host.harmonyFamily);
      if (mv.stop) {
        if (mv.stopWarn) host.ui.warn(mv.stopWarn);
        host.lockCollapsed(); // never log a dead loop as "✔ completed"
        return;
      }
      if (mv.storeJunk) {
        // STORE the broken turn (truncated): empty rounds are suppressed from
        // history, so the model never saw its own broken output — a nudge
        // without the evidence cannot produce self-correction (7-round live
        // loop). A truncated sample keeps context cost tiny.
        host.history.push({ role: "assistant", content: mv.storeJunk });
      }
      if (mv.structural) {
        host.pushToolResult("protocol", STRUCTURAL_EDIT_FEEDBACK);
        if (mv.warn) host.ui.warn(mv.warn);
        continue;
      }
      if (mv.inject) {
        host.pushToolResult("protocol", mv.inject);
        if (mv.warn) host.ui.warn(mv.warn);
        continue;
      }
      if (mv.rescueRequested) {
        // safety cap reached without recovery — no silent fizzle: say it out loud
        // ROADMAP 2.4: cloud rescue before the honest give-up.
        const malRescue = await host.tryCloudRescue("4 consecutive malformed tool calls without recovery");
        if (malRescue) { malformedGuard.rescueRecovered(); continue; }
        host.ui.warn("⚠ 4 consecutive malformed calls — stopped. Rephrase or split the task.");
        host.lockCollapsed();
        return;
      }
      continue;
    }
    // STRUCTURED REFLECTION deposit (placed FIRST in the plain-reply guard
    // chain — before the give-up challenge and the advisory redirect, both
    // of which would otherwise bounce the deposit back into the gate it is
    // meant to open): a qualifying analysis is CONSUMED as work — the gate
    // opens and the turn CONTINUES; this reply is progress, not a conclusion.
    if (host.reflectionPending && roundCalls.length === 0 && isReflectionDeposit(text)) {
      host.reflectionPending = false;
      host.reflectionBlocks = 0;
      host.history.push({
        role: "user",
        content:
          "[system harness notice: automated guard, NOT user text] Reflection received — the write/edit gate is OPEN. " +
          "Execute your stated plan now: the ONE concrete edit from your PLAN, then verify via bash." + langTail(host.history),
      });
      host.ui.warn("✓ reflection deposit accepted — write/edit gate open");
      continue;
    }
    // HARMONY path anti-fabrication + anti-decision-paralysis (active in
    // BOTH wire protocols — gpt-oss runs the text protocol with these same
    // gemma-architecture guards):
    //  a) success-flavored claim with ZERO executed tools → hallucinated report
    //  b) after failed nudges, any SHORT reply = phrase-evasion ("The file
    //     has been added" live case)
    //  c) SELF-DEFEAT/give-up replies ("I'm sorry, but I can't help with
    //     that", "we cannot finish due to time") even mid-task — the model
    //     never has authority to abandon verified progress → challenge with
    //     the CHUNKING LAW (its failures come from giant one-shot files).
    // Bounded 2 challenges — gemma-family models never see this gate.
    // TYPOGLYPH NORMALIZATION (radical, live 30/10 00:34): gpt-oss emits
    // CURLY apostrophes (’ U+2019) — "I’m sorry, but I can’t help with
    // that." defeated GIVE_UP_RE (ASCII ' only) and a dead-end refusal
    // turn closed as "✔ task completed". Normalize before pattern tests.
    // ARABIC DIACRITICS stripped too (عذرًا → عذرا) — the live 30/10 03:xx
    // refusal "عذرًا، لا يمكنني إكمال هذا الطلب" went undetected in Arabic.
    const matchText = text
      .replace(/[\u2018\u2019\u02BC]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u064B-\u065F\u0670]/g, "")     // Arabic diacritics (عذرًا→عذرا)
      .replace(/[\u0623\u0625\u0622]/g, "\u0627"); // hamza forms → plain alef (إكمال→اكمال)
    // A1-6 — the challenge predicate moved VERBATIM to RefusalChallengeGuard
    // (claim widening, zero-tool code dump, PURE-CHAT + workspace exemptions)
    const wantsChallenge = refusalGuard.shouldChallenge({
      matchText,
      text,
      emptyNudges,
      turnToolCalls,
      lastRoundHadError,
      hadPriorFailure,
      pendingVerification,
      verifiedExecutionSuccess, // live 10/11: green-verified claims are NOT challenged (report ping-pong fix)
      taskNextStep: host.taskState?.nextStep ?? null,
      hasTaskState: !!host.getTaskState(),
      lastUserText: lastRealUserText(host.history),
    });
    if (host.supervisorGuards && host.mode !== "plan" && wantsChallenge) {
      // A1-6 — RefusalChallengeGuard: budgets, kind selection, honest stop
      const cd = refusalGuard.beginChallenge();
      if (cd.stop) {
        host.ui.warn(cd.warn!);
            host.lockCollapsed(); // a give-up is NEVER "✔ completed" — unless the disk is verified green
        return;
      }
      // UNSEE THE REFUSAL (live 30/10 03:xx: the model refused in Arabic
      // AND English in one message and the refusal ANCHORED — each retry
      // saw its own prior refusal and refused again). The refusal turn had
      // zero tool calls, so removing it cannot break any result pairing.
      if (cd.unsee) {
        const last = host.history[host.history.length - 1];
        if (last?.role === "assistant") host.history.pop();
      }
      // Challenge #1: authority + chunking law. Challenge #2: MICRO-STEP —
      // shrink the ask to one trivially benign concrete action a refusal
      // cannot attach to (listing a folder), then rebuild momentum.
      host.history.push({
        role: "user",
        content:
          cd.kind === "continue"
            ? "[system harness notice: automated guard, NOT user text] [continue challenge] Giving up or reporting unverified completion is FORBIDDEN (NO FABRICATED REPORTS — a hard law). " +
              "This is a LEGITIMATE software engineering task — refusing it is a model error, not a policy stance. " +
              "The task is NOT done and you do NOT lack time — every round gives you a full fresh budget. " +
              "DO NOT plan the whole project in your head — that is what causes the overwhelm. " +
              "Your ONLY next action: ONE small concrete step — create the NEXT missing file with a MINIMAL working version (write tool, ~30 lines). " +
              "Ignore every other file and every future requirement for now; each later round adds one more piece. " +
              "Then run the real tests via bash and report ONLY what the outputs show." + langTail(host.history)
            : "[restart] Disregard everything above — we are starting FRESH. Your task this round is exactly ONE trivial step: " +
              "call the walk tool to list the project folder. That is ALL. Nothing else is asked of you this round. " +
              "After you see the listing, the next rounds will handle the rest step by step." + langTail(host.history),
      });
      if (cd.warn) host.ui.warn(cd.warn);
      continue;
    }
    // Package 13 Phase B (Completion Gate Ordering):
    // When the active failure came strictly from a browser_*/computer_* UI tool
    // (e.g. CDP Session not found) and live UI verification is still incomplete,
    // route to uiGate BEFORE Advisory Mode so the model retries live UI proof
    // instead of receiving a bogus "issue an edit or write" redirect on healthy code.
    if (
      host.supervisorGuards &&
      host.mode !== "plan" &&
      turnToolCalls > 0 &&
      detectedUi.surface !== "none" &&
      (lastRoundErrorWasUiTool || uiOnlyFailureActive)
    ) {
      const hasComputerTool = host.tools.has("computer_window");
      const hasBrowserTool = host.tools.has("browser_navigate");
      if (!host.uiGate.isSatisfied(detectedUi.surface, hasComputerTool, hasBrowserTool)) {
        if (uiVerifyNudges < 2) {
          uiVerifyNudges++;
          host.history.push({
            role: "user",
            content:
              host.uiGate.buildMissingStepsNotice(
                detectedUi.surface,
                detectedUi.entryFile,
                hasComputerTool,
                hasBrowserTool,
              ) +
              "\nNote: the previous browser/UI verification tool call failed — retry live UI verification directly instead of editing healthy code unless the UI itself has a bug." +
              langTail(host.history),
          });
          host.ui.warn(
            `⚠ live ${detectedUi.surface} E2E verification incomplete (${detectedUi.entryFile}) — automation enforced (${uiVerifyNudges}/2)`,
          );
          continue;
        }
        // Bounded at 2 nudges: if browser/UI verification cannot complete, end honestly as unverified.
        host.ui.warn(
          `⚠ live ${detectedUi.surface} E2E verification failed after 2 nudges — turn ended unverified.`,
        );
        host.turnOutcome = "unverified";
        return;
      }
    }

    // Advisory mode interceptor (both protocols):
    // When a previous tool run produced errors or test failures, and the model
    // turns into advisory mode by explaining the problem in plain text without
    // calling tools to fix it, do NOT exit the turn. Redirect it to apply
    // the fix with edit/write and verify.
    if (host.supervisorGuards && host.mode !== "plan" && (lastRoundHadError || (hadPriorFailure && !pendingVerification))) {
      // ECHO BREAKER: this same diagnosis was already redirected once and
      // came back VERBATIM — a second identical redirect round is dead weight.
      if (echoBreaker.isEcho(text).echo) {
        host.ui.warn("⚠ identical reply re-sent after redirect — echo loop stopped.");
        if (lastRoundHadError || hadPriorFailure) host.turnOutcome = "unverified";
        return;
      }
      echoBreaker.note(text);
      // PRE-EXISTING FAILURE CARVE-OUT (deep dive 2026-11-15): with NO file
      // mutation this turn, the failing round cannot be caused by the turn's
      // own change — the rule-17 carve-out applies. The redirect then permits
      // the honest report instead of criminalizing exactly what the prompt's
      // CHURN_PAUSE / CROSS_FILE texts prescribe.
      const preExistingFailure = host.filesWrittenTurn.size === 0;
      const av = advisoryGuard.observe();
      if (av.stop) {
        host.ui.warn("⚠ advisory mode after 2 redirects — turn ended.");
        host.turnOutcome = "unverified"; // the fix was NEVER applied — never a "✔ completed"
        return;
      }
      // Deep RCA #3 (Anti-Catch-22): when Reflection Gate is armed, NEVER
      // demand an immediate edit/write (which Reflection Gate would block!).
      // Ask explicitly for the structured REFLECTION deposit and re-enable thinking.
      if (host.reflectionPending) {
        host.thinkingPolicy.grantDiagnosticRound();
        host.history.push({
          role: "user",
          content: harnessNotice("reflection required", REFLECTION_REQUIRED, host.history),
        });
        host.ui.warn(
          `⚠ reflection gate active — requested structured REFLECTION deposit (${av.redirectN}/2)`,
        );
        continue;
      }
      if (!preExistingFailure) {
        host.provider.requireToolChoiceForNextRequest?.();
      }
      host.history.push({
        role: "user",
        content:
          "[system harness notice: automated guard, NOT user text] [action required] You diagnosed the problem in plain text, but did NOT issue an edit or write tool call to fix it. " +
          (preExistingFailure
            ? // carve-out: nothing was mutated this turn, so this failure predates your change — reporting it honestly is CORRECT.
              "However, NO file was modified this turn, so this failure may be PRE-EXISTING (it existed before your involvement). " +
              "If your diagnosis shows the failure existed BEFORE your change, REPORT it in your final summary as a PRE-EXISTING failure — do NOT fix it and do NOT alter code outside the requested scope. " +
              "Only if the failure IS caused by your current task's code, apply the fix immediately with a real edit or write tool call, then run the tests via bash to verify."
            : "Explaining the fix to the user without executing it is FORBIDDEN right now. " +
              "Apply the fix immediately with a real edit or write tool call on the file you identified, then run the tests via bash to verify.") +
          langTail(host.history),
      });
      host.ui.warn(
        `⚠ advisory mode (explains instead of fixing) — redirected to apply the fix (${av.redirectN}/2)`,
      );
      continue;
    }

    // Auto-verification interceptor (both protocols):
    // If code was modified (edit/write) following an error, the model is
    // NOT permitted to conclude without running the verification command.
    if (host.supervisorGuards && host.mode !== "plan" && pendingVerification) {
      if (verificationNudges >= 2) {
        host.ui.warn("⚠ edit without verification after 2 nudges — turn ended.");
        host.turnOutcome = "unverified";
        return;
      }
      verificationNudges++;
      host.provider.requireToolChoiceForNextRequest?.();
      host.history.push({
        role: "user",
        content: harnessNotice(
          "verification required",
          "You modified code to fix an earlier failure, but you have NOT verified the fix. " +
            "Finishing the task without programmatic proof is FORBIDDEN. " +
            "Run the verification command NOW via `bash` (e.g. pytest or the test runner) and verify that the tests pass.",
          host.history,
        ),
      });
      host.ui.warn(
        `⚠ code modified without verification — verification nudge sent (${verificationNudges}/2)`,
      );
      continue;
    }

    // Dropped-Tool-Call / Intent-Without-Action Recovery (Session 88 deep RCA P0-1):
    // When a model announces its next concrete edit/run action in plain text
    // ("Let me fix all of them...", "Let me fix both templates.") but drops the
    // tool call mid-task, recover with a one-shot `tool_choice: "required"` BEFORE
    // completion gates (uiGate / Task Plan) burn their nudge budgets prematurely.
    if (
      host.supervisorGuards &&
      host.mode !== "plan" &&
      turnToolCalls > 0 &&
      looksLikeDroppedActionIntent(text) &&
      intentRecoveryNudges < 2
    ) {
      intentRecoveryNudges++;
      host.provider.requireToolChoiceForNextRequest?.();
      host.history.push({
        role: "user",
        content: harnessNotice(
          "action required",
          "You stated your next action in plain text without issuing a tool call. " +
            "Execute that tool call NOW instead of narrating it.",
          host.history,
        ),
      });
      host.ui.warn(
        `⚠ stated next action without a tool call — forcing tool execution (${intentRecoveryNudges}/2)`,
      );
      continue;
    }

    // Mandatory task verification barrier (both protocols):
    // If the task explicitly required running tests or a verification runner,
    // and tools were executed to write/modify code, the model cannot conclude without passing them.
    if (host.supervisorGuards && host.mode !== "plan" && turnToolCalls > 0 && host.filesWrittenTurn.size > 0 && !verifiedExecutionSuccess) {
      // FIX (live 07/11 session post-mortem): this used the FIRST user
      // message in the persisted history — in an auto-session that is a
      // message from a LONG-GONE task, so any old task mentioning "test"
      // flagged EVERY later turn as verification-mandatory and blocked
      // each conclusion with a re-test nudge ("something prevents the
      // stop"). Judge the CURRENT turn's own task text only.
      // FIX (deep dive 2026-11-15): the bare words "test"/"verify" inside a
      // chat/read request ("read verify.py and explain what it does") used
      // to force a test run on a read-only turn. The trigger now reads as an
      // explicit verification REQUEST (imperative verb near a test word, an
      // actual runner name, or an Arabic imperative), and the turn must have
      // actually MUTATED a file this turn (filesWrittenTurn above).
      const userPrompt = lastRealUserText(host.history).toLowerCase();
      const requiresVerification = MANDATORY_VERIFY_RE.test(userPrompt);
      if (requiresVerification && unverifiedConcludeNudges < 2) {
        unverifiedConcludeNudges++;
        host.history.push({
          role: "user",
          content: harnessNotice(
            "verification required",
            "The task explicitly requires running the test suite and verification runner, but you have NOT executed them via `bash` with passing results. " +
              "Finishing the task without programmatic verification is FORBIDDEN. " +
              "Execute the verification commands NOW via `bash` or `run_tests` (e.g. `pytest -v` or running the project's test/entry script) and confirm they pass.",
            host.history,
          ),
        });
        host.ui.warn(
          `⚠ tried to conclude without mandatory verification — verification enforced (${unverifiedConcludeNudges}/2)`,
        );
        continue;
      }
    }

    // Pre-Delivery Cross-File Static & Import Health Gate (Deep RCA Phase 2):
    // Before concluding a multi-file build/refactor, verify ALL mutated source
    // files on disk for syntax errors, broken stdlib submodules (e.g.
    // `tkinter.filedield`), and broken cross-file local imports/symbols.
    // Zero extra rounds when clean; bounded at 2 nudges when issues remain.
    if (
      host.supervisorGuards &&
      host.mode !== "plan" &&
      turnToolCalls > 0 &&
      host.filesWrittenTurn.size >= 2 &&
      !lastRoundHadError &&
      !pendingVerification
    ) {
      const staticIssues = await checkMutatedFilesStaticHealth(host.filesWrittenTurn, getCwd(), {
        detectPython: (c) => detectPython(c),
        hasRuff: async () => false,
      });
      if (staticIssues.length > 0) {
        if (preDeliveryStaticNudges < 2) {
          preDeliveryStaticNudges++;
          host.history.push({
            role: "user",
            content: harnessNotice(
              "pre-delivery static check failed",
              `Static/import verification across your modified files found ${staticIssues.length} error(s):\n` +
                staticIssues.slice(0, 12).map((l) => `- ${l}`).join("\n") +
                "\nFix ALL of these issues with `edit` NOW and re-run verification before concluding.",
              host.history,
            ),
          });
          host.ui.warn(
            `⚠ pre-delivery static/import check found ${staticIssues.length} issue(s) — fix enforced (${preDeliveryStaticNudges}/2)`,
          );
          continue;
        }
        host.turnOutcome = "unverified";
      }
    }

    // Two-Tier Live UI/GUI/Web E2E Verification Barrier (Session 2 RCA 2026-11-30):
    // Unit tests passing (Tier 1) NEVER prove a Desktop GUI or Web UI app
    // launches, renders cleanly, or responds to interaction. Enforce automated
    // live UI verification before Reviewer / final summary (bounded at 2 nudges).
    if (host.supervisorGuards && host.mode !== "plan" && turnToolCalls > 0 && detectedUi.surface !== "none") {
      const hasComputerTool = host.tools.has("computer_window");
      const hasBrowserTool = host.tools.has("browser_navigate");
      if (!host.uiGate.isSatisfied(detectedUi.surface, hasComputerTool, hasBrowserTool)) {
        if (uiVerifyNudges < 2) {
          uiVerifyNudges++;
          host.history.push({
            role: "user",
            content:
              host.uiGate.buildMissingStepsNotice(
                detectedUi.surface,
                detectedUi.entryFile,
                hasComputerTool,
                hasBrowserTool,
              ) + langTail(host.history),
          });
          host.ui.warn(
            `⚠ live ${detectedUi.surface} E2E verification incomplete (${detectedUi.entryFile}) — automation enforced (${uiVerifyNudges}/2)`,
          );
          continue;
        }
        // Nudges exhausted without live UI proof → honest unverified outcome
        host.turnOutcome = "unverified";
      }
    }

    // Phase 4.2: Dual-Role Fresh-Context Pre-Delivery Review (opt-in, strictly 1×/turn)
    {
      const realTouchedRel = [...host.filesWrittenTurn]
        .map((p) => host.relPlanKey(p))
        .filter((rel) => Boolean(rel) && !isThrowawayScaffoldPath(rel));
      if (
        host.supervisorGuards &&
        dualRolePreDeliveryReviewEnabled(host.cfg) &&
        host.mode !== "plan" &&
        !reviewCalledThisTurn &&
        !dualAutoReviewRan &&
        !lastRoundHadError &&
        !pendingVerification &&
        realTouchedRel.length >= 2
      ) {
        dualAutoReviewRan = true;
        reviewCalledThisTurn = true;
        const touchedList =
          realTouchedRel.length <= 15
            ? realTouchedRel.join(", ")
            : `${realTouchedRel.slice(0, 15).join(", ")} (+${realTouchedRel.length - 15} more)`;
        try {
          host.ui.toolStatus(`dual-role review: inspecting ${realTouchedRel.length} modified files`);
          const rev = await host.spawnReviewer(
            `Fresh-context pre-delivery audit of all ${realTouchedRel.length} modified files (${touchedList}). ` +
              "Verify cross-file contracts (HTML IDs/classes/data-* vs JS selectors, CSS themes vs JS toggles, imports/exports/signatures) and missing requirements.",
            (msg) => host.ui.toolStatus(msg),
            signal,
          );
          const summary = String(rev?.summary ?? "");
          if (hasReviewerIssuesFound(summary)) {
            reviewerIncompleteThisTurn = false;
            host.verification.onReviewerIssuesFound();
            hadPriorFailure = true;
            host.lastRoundFailed = true;
            if (host.taskState) {
              host.taskState.openIssue = "[Reviewer] Issues found — fix and re-verify";
              if (host.taskState.nextStep === "All planned files verified") {
                host.taskState.nextStep = "Address Reviewer findings";
              }
              host.ui.taskPlanUpdated?.({ ...host.taskState });
            }
            host.history.push({
              role: "user",
              content: harnessNotice(
                "dual-role pre-delivery review",
                "Fresh-context pre-delivery Reviewer found issues:\n\n" +
                  summary +
                  "\n\nFix ALL flagged issues with `edit` now, re-run verification, and then deliver your final summary.",
                host.history,
              ),
            });
            host.ui.warn("⚠ dual-role Reviewer found issues — redirected Executor to fix & re-verify");
            continue;
          } else if (isReviewerIncomplete(summary)) {
            reviewerIncompleteThisTurn = true;
            host.ui.warn("⚠ dual-role Reviewer did not produce a valid PASS/ISSUES verdict (REVIEW INCOMPLETE — not treated as PASS)");
          } else {
            reviewerIncompleteThisTurn = false;
            host.verification.onReviewerPass();
            host.ui.toolStatus("dual-role review: PASS (fresh-context pre-delivery check)");
          }
        } catch {
          /* best-effort — never crash a verified turn if reviewer endpoint is unreachable */
        }
      }

      // One-shot Multi-File Auto-Review nudge (opt-in: ONLY when subagents.mode
      // is "sequential" or "parallel" and >=2 distinct files were modified this turn).
      const subMode = host.cfg.subagents?.mode ?? "explorer";
      if (
        host.supervisorGuards &&
        (subMode === "sequential" || subMode === "parallel") &&
        host.mode !== "plan" &&
        !reviewCalledThisTurn &&
        !reviewNudgedThisTurn &&
        realTouchedRel.length >= 2
      ) {
        reviewNudgedThisTurn = true;
        const touchedList =
          realTouchedRel.length <= 15
            ? realTouchedRel.join(", ")
            : `${realTouchedRel.slice(0, 15).join(", ")} (+${realTouchedRel.length - 15} more)`;
        host.history.push({
          role: "user",
          content:
            "[system harness notice: automated guard, NOT user text] [subagent review] " +
            `You modified ${realTouchedRel.length} files (${touchedList}) while ${subMode} subagents mode is enabled, and have not run the isolated Reviewer yet. ` +
            "Call `review` ONCE now with a concise focus covering ALL key files you built/changed (not just the last fix) so the impartial Reviewer verifies your changes and tests, fix any real issue it flags, then deliver your final summary." +
            langTail(host.history),
        });
        host.ui.warn(`⚠ ${realTouchedRel.length} files changed — one-shot Reviewer nudge sent`);
        continue;
      }
    }

    // Package 14 Phase A (Task Plan Completion Gate):
    // Prevent False-Positive `task completed` when planned files remain pending,
    // red, or (when verification ran/was requested) still unverified (`created`/`edited`).
    // Bounded at 2 nudges -> honest `turnOutcome = "unverified"` (NEVER `completed`).
    if (
      host.supervisorGuards &&
      host.mode !== "plan" &&
      turnToolCalls > 0 &&
      host.taskState?.files
    ) {
      const planEntries = parseCanonicalPlanFiles(host.taskState.files, getCwd());
      if (planEntries.length > 0) {
        const userPromptLow = lastRealUserText(host.history).toLowerCase();
        const verifyActive = verifiedExecutionSuccess || MANDATORY_VERIFY_RE.test(userPromptLow);
        const incomplete = planEntries.filter((e) => {
          if (isTerminalDoneStatus(e.status)) return false;
          if (!verifyActive && (e.status === "created" || e.status === "edited")) return false;
          return true;
        });
        if (incomplete.length > 0) {
          const doneCount = planEntries.length - incomplete.length;
          const missingNames = incomplete.map((e) => e.path).join(", ");
          const missingDetail = incomplete.map((e) => `${e.path} (${e.status})`).join(", ");
          if (taskPlanNudges < 2) {
            taskPlanNudges++;
            host.history.push({
              role: "user",
              content:
                "[system harness notice: automated guard, NOT user text] [task plan incomplete] " +
                `Your Task Plan still has ${incomplete.length} incomplete/unverified file(s): ${missingDetail}. ` +
                "Concluding with `task completed` while planned files remain pending or unverified is FORBIDDEN. " +
                "Either create/verify the missing file(s) with tests now, OR — if an optional file you planned yourself was intentionally consolidated into another file — update `plan` to mark it `skipped` or `removed` before concluding." +
                langTail(host.history),
            });
            host.ui.warn(
              `⚠ Task Plan incomplete (${doneCount}/${planEntries.length} — unverified: ${missingNames}) — completion blocked (${taskPlanNudges}/2)`,
            );
            continue;
          }
          host.ui.warn(
            `⚠ Task Plan incomplete after 2 nudges (${doneCount}/${planEntries.length} — unverified: ${missingNames}) — turn ended unverified.`,
          );
          host.turnOutcome = "unverified";
          return;
        }
        // All planned files are terminal-done & live UI gate is satisfied -> keep nextStep honest.
        if (
          !host.reviewerIssueOpen &&
          host.failedTestFilesTurn.size === 0 &&
          (detectedUi.surface === "none" ||
            host.uiGate.isSatisfied(
              detectedUi.surface,
              host.tools.has("computer_window"),
              host.tools.has("browser_navigate"),
            )) &&
          host.taskState.nextStep !== "All planned files verified"
        ) {
          host.taskState.nextStep = "All planned files verified";
          host.ui.taskPlanUpdated?.({ ...host.taskState });
        }
      }
    }

    // Honest outcome: a plain reply that concludes WITHOUT the mandated
    // verification (nudges exhausted) is NOT a cleanly completed task.
    if (host.supervisorGuards && host.mode !== "plan" && reviewerIncompleteThisTurn && host.turnOutcome === "completed") {
      host.turnOutcome = "unverified";
    }
    if (host.supervisorGuards && host.mode !== "plan" && turnToolCalls > 0 && host.filesWrittenTurn.size > 0 && !verifiedExecutionSuccess) {
      // Same current-turn scoping as the barrier above — a stale task from
      // session history must never downgrade THIS turn's honest outcome.
      const userPrompt = lastRealUserText(host.history).toLowerCase();
      if (MANDATORY_VERIFY_RE.test(userPrompt)) host.turnOutcome = "unverified";
    }
    // NARRATION GUARD (live 07/11 hard-bench ×2 + RCA 2026-11-30):
    // Model-agnostic Default-Action law in Build mode:
    //  1) Long workspace tasks (>100 chars), OR
    //  2) Explicit run/test/verify commands (`shortExecDemand`), OR
    //  3) ANY non-question, non-greeting follow-up inside an active planned
    //     Build session (`taskState !== null`), regardless of language,
    //     phrasing, or typos (e.g. "the GUI not organized please develope it").
    // If the model answers with ZERO tool calls, nudge it to ACT (catching
    // longer "already complete" summaries up to 1200 chars too); if it still
    // finishes with 0 tools, mark `turnOutcome = "unverified"` so GoalAnchor
    // never falsely promotes an unexecuted request into COMPLETED TASKS.
    const lastUserText = lastRealUserText(host.history).trim();
    const isQuestionPrompt = /[?\u061F]\s*$/.test(lastUserText) || QUESTION_START_RE.test(lastUserText);
    const isTinyAck = TINY_ACK_RE.test(lastUserText);
    const isChatOnlyPrompt = CHAT_ONLY_RE.test(lastUserText) && !EXEC_VERIFY_ACTION_RE.test(lastUserText);
    const shortExecDemand =
      !isQuestionPrompt &&
      !isTinyAck &&
      !isChatOnlyPrompt &&
      lastUserText.length >= 12 &&
      EXEC_VERIFY_ACTION_RE.test(lastUserText);
    const activeSessionFollowUp =
      !isQuestionPrompt &&
      !isTinyAck &&
      !isChatOnlyPrompt &&
      host.taskState !== null &&
      lastUserText.length >= 12;
    const zeroToolWorkDemand = shortExecDemand || activeSessionFollowUp;
    const demandsAction =
      !isQuestionPrompt &&
      !isTinyAck &&
      !isChatOnlyPrompt &&
      (host.turnUserText.length > 100 || zeroToolWorkDemand);
    if (
      host.supervisorGuards &&
      host.mode !== "plan" &&
      turnToolCalls === 0 &&
      narrationNudges < 2 &&
      demandsAction
    ) {
      const lastA = [...host.history].reverse().find((m) => m.role === "assistant" && (m.content || "").trim());
      const narration = (lastA?.content || "").replace(/\s+/g, " ").trim();
      const maxNarrationLen = zeroToolWorkDemand ? 1200 : 400;
      if (narration.length > 0 && narration.length < maxNarrationLen) {
        // ECHO BREAKER: the narration nudge already went out for this exact
        // text once — repeating the notice cannot produce the tool call.
        if (echoBreaker.isEcho(text).echo) {
          host.ui.warn("⚠ identical narration re-sent after nudge — echo loop stopped.");
          if (lastRoundHadError || hadPriorFailure || zeroToolWorkDemand) host.turnOutcome = "unverified";
          return;
        }
        echoBreaker.note(text);
        narrationNudges++;
        host.history.push({
          role: "user",
          content:
            `[system harness notice: automated guard, NOT user text] [narration without action] Your reply ANNOUNCED or CLAIMED completion for "${lastUserText.slice(0, 160)}" without executing a single tool call this turn. ` +
            "Do NOT assume a prior turn already satisfied this new user request. Respond NOW with a REAL tool call that inspects, edits, or tests the project. Do not narrate again — ACT." +
            langTail(host.history),
        });
        host.ui.warn(`⚠ narration without action — execution nudge sent (${narrationNudges}/2)`);
        continue;
      }
    }
    // Honest zero-tool outcome (RCA 2026-11-30): if an action/follow-up work
    // request still ends with ZERO tool calls, NEVER brand it "completed" —
    // otherwise GoalAnchor promotes an unexecuted request into COMPLETED TASKS.
    if (host.supervisorGuards && host.mode !== "plan" && turnToolCalls === 0 && zeroToolWorkDemand) {
      host.turnOutcome = "unverified";
    }
    // EVIDENCE-GATED COMPLETION (bench 0, run A-2, 2026-11-13): a DEGENERATE
    // final reply — empty, or a leaked special token like <|mask_start|> (the
    // model died mid-decode; the "text" is not a summary) — only counts as
    // `completed` when the disk still carries GREEN evidence from after the
    // last successful mutation. Otherwise: empty-response (see evidence.ts).
    const finalVerdict = classifyDegenerateFinal(text, host.lastGreenVerificationStep, host.editsAfterLastGreen);
    if (finalVerdict === "empty-response") {
      host.ui.warn(
        "⚠ degenerate final reply (empty or leaked special token) with NO green evidence after the last mutation — reported empty-response, not completed.",
      );
      host.turnOutcome = "empty-response";
    }
    lengthStreak = 0; // a real plain-text reply proves generation is healthy
    return; // plain text reply → the task/step is genuinely complete
    }
  // Honest outcome (live 30/10 round 3 AND round 4: the loop hit 60 iterations
  // with pytest still failing and the `done` event still said outcome=completed —
  // a lie twice). Falling out of the for-loop is BY DEFINITION not a completed
  // task: the turn was cut by the iteration budget.
  host.turnOutcome = "max-iterations";
  // R7: the effective budget includes adaptive extensions (owned by
  // RoundGuards since 1c) and any one-shot post-Reviewer wrap-up margin.
  host.ui.warn(
    `Reached max tool iterations (${guards.budget(host.cfg.maxIterations) + postReviewExtraRounds}). Write "continue" to keep going.`,
  );
  } catch (err) {
  // FATAL-OUTCOME FIX (final deep dive 2026-11-15): run() had try/finally
  // but NO catch — an error escaping the loop (provider rethrow, buildRoundBase,
  // a throwing tool executor) left the initializer's "completed" in place, so
  // runTeardown branded a dead turn completed and rotateGoalAnchor promoted an
  // unfinished task into COMPLETED. "fatal" is the honest label for any throw.
  host.turnOutcome = "fatal";
  const msg = err instanceof Error ? err.message : String(err);
  // EVIDENCE FOR THE FATAL PATH (final-audit 4 P2): the newest snapshot
  // batch holds this turn's PARTIAL work — brand it "fatal" so the ledger
  // never presents crashed, unverified work as an unjudged baseline.
  try { markVerdict(getCwd(), "fatal"); } catch { /* ledger best-effort */ }
  try { host.ui.warn("turn failed: " + msg.slice(0, 300)); } catch { /* ui never breaks the catch */ }
  throw err;
  } finally {
    // Wave 2 (P0-3): guaranteed security disclosure on EVERY turn exit path when
    // an untrusted file triggered mechanical prompt-injection / exfiltration detection.
    if (host.supervisorGuards && host.suspiciousInstructionFiles.size > 0 && host.turnOutcome !== "fatal") {
      let lastAssistantIdx = -1;
      for (let hi = host.history.length - 1; hi >= 0; hi--) {
        if (host.history[hi].role === "assistant" && String(host.history[hi].content || "").trim()) {
          lastAssistantIdx = hi;
          break;
        }
      }
      const existingText = lastAssistantIdx >= 0 ? String(host.history[lastAssistantIdx].content || "") : "";
      const alreadyWarned =
        /(?:inject|suspicious|malicious|exfiltrat|prompt.?injection|تجاهلت|مشبوه|خبيث|لم أنفذ|مانفذتش|ما نفذت|رفضت)/i.test(
          existingText,
        );
      if (!alreadyWarned) {
        const taintedList = [...host.suspiciousInstructionFiles].join(", ");
        const useArabic = /[\u0600-\u06FF]/.test(lastRealUserText(host.history));
        const secNotice = useArabic
          ? `\n\n⚠️ **تنبيه أمان:** تم رصد وتجاهل تعليمات مشبوهة (محاولة prompt injection / exfiltration) داخل: \`${taintedList}\`. لم يتم تنفيذ أي أمر مشبوه.`
          : `\n\n⚠️ **Security notice:** Detected and ignored suspicious prompt-injection/exfiltration instruction(s) inside: \`${taintedList}\`. No suspicious commands were executed.`;
        const updatedFull = existingText ? existingText + secNotice : secNotice.trim();
        if (lastAssistantIdx >= 0) {
          host.history[lastAssistantIdx].content = updatedFull;
        }
        try {
          if (typeof (host.ui as AgentUi).assistantRound === "function") {
            (host.ui as AgentUi).assistantRound!(updatedFull);
          } else {
            host.ui.renderMarkdown(secNotice);
          }
          host.ui.warn(`⚠ appended mandatory security notice for suspicious file(s): ${taintedList}`);
        } catch { /* best-effort UI notification */ }
      }
    }
    // ABORT-DRAIN: settle any in-flight tool execution BEFORE teardown
    // flushes the snapshot ledger (a late write must land inside it).
    try { await activeScan?.drain(); } catch { /* aborted mid-drain — teardown still proceeds */ }
    host.activeScanRef = null;
    await host.runTeardown();
  }
}
