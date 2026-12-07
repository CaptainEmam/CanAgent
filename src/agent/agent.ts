import { TOOLS, pyrunTool } from "../tools";
import { PluginHost } from "../plugins";
import { projectRoot, saveConfigPartial, endpointPort } from "../config";
import { systemPrompt, HARMONY_PLAN_SECTION } from "./prompt";
import { nativeSystemPrompt } from "./native_prompt";
import { gemmaSystemPrompt, GEMMA_THOUGHT_TAIL } from "./gemma_prompt";
import { isGemmaModel } from "../gemma";
import { OpenAIProvider, type ChatMessage, type NativeToolCall } from "../providers/openai";
import { createProvider, type LLMProvider } from "../providers/factory";
import { isLocalEndpoint } from "../providers/spend-guard";
import type { Config } from "../config";
import type { Tool, WorkflowPermissionGate } from "../types";
import { getCwd } from "../runtime";
import { probeSystemEnv, formatSysEnv, type SysEnv } from "../sysprobe";
import { pidsListeningOnPort, commandLineMatchesSpawn } from "./teardown";
import { exec as execShell } from "node:child_process";
import {
  parseCanonicalPlanFiles,
  formatCanonicalPlanFiles,
  normalizePlanPath,
  matchesPlanEntry,
  isSkippedOrRemovedStatus,
  isTerminalDoneStatus,
} from "./taskplan";
import { estimateMessagesTokens, estimateTokens } from "../tokens";
import { createSubagent, createReviewerSubagent, createContractPlanner, runParallelWorkers, type ParallelWorkerTask } from "./subagent";
import { dualRolePreDeliveryReviewEnabled } from "./roles";
import { workflowEngine, WORKFLOW_LIFECYCLE_TOOLS } from "../workflow/engine";
import { createRescuer, rescueEnabled, type RescuePayload, type Rescuer } from "./rescue";
import { compressToolMsg, renderSessionFiles, buildSessionContractMap } from "./round-context";
import { TurnVerificationState } from "./verification-state";
import { UiVerificationGate, detectAppSurface } from "./ui-verify-gate";
import { RoundGuards } from "./round-guards";
import type { RoundScanner, DeferredResult } from "./round-executor";
import {
  DIAGNOSTIC_CMD_RE,
  verificationOutputOk,
  DEGENERATE_FINAL_RE,
} from "./evidence";
import { AgentPhaseFSM } from "./phase-fsm";
import { completedTasksNote, unfinishedTasksNote, compactSystemPrompt, INITIAL_GOAL_STATE, type GoalAnchorState } from "./goal-anchor";
import { ObjectiveGuardLedger, type ObjectiveGuardEvent } from "./objective-guard";
import { CommandLoopGuard, HangGuard } from "./guards";
import type { ParsedToolCall } from "./toolparse";
import { ThinkingPolicy } from "./thinking-policy";
import {
  PLAN_MODE_BLOCKED_TOOLS,
  parseApplyPatch,
  aliasNativeName,
  isThrowawayScaffoldPath,
  pythonHeredocBody,
} from "./tel-parser";
import {
  readAgentsMemory,
  buildWorkspaceMap,
  probeSmartWorkspace,
  COMPACT_SYSTEM,
  lastRealUserText,
  langTail,
  droppedTranscript,
  normPath,
} from "./workspace-map";
import {
  runTurnTeardown,
  isParallelReadOnlyCall,
  execParallelReadBatchImpl,
  execToolCallImpl,
  flushPendingSnapshotImpl,
  recentFailureDigestImpl,
  pushToolResultImpl,
  type AgentUi,
  type ToolDispatchHost,
} from "./tool-dispatch";
import { runTurnLoop, type TurnLoopHost } from "./turn-loop";
import fs from "node:fs";
import path from "node:path";

// Backward-compatible re-exports for every existing importer & test suite
export { DIAGNOSTIC_CMD_RE };
export {
  TOOL_BLOCK_RE,
  extractToolCalls,
  parseOneTool,
  normalizeBadEscapes,
  salvageTrailingArgs,
  rescueDoubleEscapedWrite,
  type ParsedToolCall,
} from "./toolparse";
export {
  PARALLEL_READONLY_TOOLS,
  PLAN_MODE_BLOCKED_TOOLS,
  isPlanModeMutatingBash,
  isThrowawayScaffoldPath,
  looksLikeDroppedActionIntent,
  extractHarmonyTel,
  extractGemmaTel,
  collapseRepeatedBlocks,
  collapseDegenerateRepetition,
} from "./tel-parser";
export type { AgentUi } from "./tool-dispatch";

export class Agent {
  private history: ChatMessage[] = [];
  private provider: LLMProvider;
  private tools: Map<string, Tool>;
  /** PLUGIN SYSTEM (ROADMAP C5 + plugins pilot): MCP tools + skills, loaded
   *  lazily at the first run() so the constructor stays sync. */
  private pluginHost: PluginHost;
  private pluginsLoaded = false;
  /** F11: workspace skills DENIED this session — never re-asked, never injected. */
  private deniedWorkspaceSkills = new Set<string>();
  /** Names registered by the LAST plugin load — reloadPlugins() removes
   *  exactly these (mcp__* tools and the native browser/computer tools). */
  private pluginToolNames = new Set<string>();
  // A1-5: malformed-protocol tracking moved to the tested MalformedGuard
  // (src/agent/guards.ts) — shared streak across BOTH malformed sites.

  /** Native path: bash command repeat & failure tracking (A1: extracted to
   *  the tested CommandLoopGuard — pipeline guard #1, src/agent/guards.ts) */
  private cmdLoop = new CommandLoopGuard();
  /** HANG-WATCH (A1): consecutive bash timeout-kills → fast-fail + honest
   *  environment-stalled outcome instead of a 30-round misdiagnosis spiral. */
  private hangGuard = new HangGuard();
  /** 30s cap for the NEXT bash attempts while a hang is suspected (null off) */
  private pendingBashTimeoutCap: number | null = null;
  /** B3 — failed bash outputs this turn (capped); verified turns persist
   *  their deterministic hints into AGENTS.md at teardown */
  private turnFailedBashOutputs: string[] = [];
  /** Native path: force write tool after identical string edit failure */
  private forceWriteOnlyForFile = "";

  /** Unified per-turn verification, lock, unlock-budget, reviewer-issue, and
   *  duplicate-success state machine (single source of truth — agent/verification-state.ts).
   *  Backward-compatible getters below preserve every existing internal/test contract. */
  private verification = new TurnVerificationState();
  /** Two-Tier Automated UI/GUI/Web E2E Verification Gate (Session 2 RCA 2026-11-30). */
  private readonly uiGate = new UiVerificationGate();
  private get verifiedFiles(): Set<string> { return this.verification.verifiedFiles; }
  private get failedTestFilesTurn(): Set<string> { return this.verification.failedTestFilesTurn; }
  private get reviewerIssueOpen(): boolean { return this.verification.reviewerIssueOpen; }
  private set reviewerIssueOpen(v: boolean) { this.verification.reviewerIssueOpen = v; }
  private get phantomPolishBlocks(): number { return this.verification.phantomPolishBlocks; }
  private set phantomPolishBlocks(v: number) { this.verification.phantomPolishBlocks = v; }
  private get phantomStop(): boolean { return this.verification.phantomStop; }
  private set phantomStop(v: boolean) { this.verification.phantomStop = v; }
  private get successSig(): Map<string, number> { return this.verification.successSig; }
  private filesWrittenTurn = new Set<string>();
  /** Wave 2 (P0-2B): workspace-relative lowercased keys of files read during this
   *  session (used to distinguish untouched pre-existing reference/test files from
   *  never-created deliverables inside `plan` ground-truth enforcement). */
  private readFilesSession = new Set<string>();
  /** Wave 2 (P0-2B): mirror of current-turn verified execution success for `plan`. */
  private verifiedExecutionTurn = false;
  /** Wave 2 (P0-3): untrusted files that triggered mechanical prompt-injection /
   *  exfiltration detection in this turn (taint state for secret-read guard and
   *  guaranteed user security disclosure on final delivery). */
  private suspiciousInstructionFiles = new Set<string>();
  /** Compact diff hunks captured from this turn's write/edit calls so the
   *  isolated Reviewer sees exact modified lines even in non-git workspaces. */
  private turnDiffs: string[] = [];
  /** Count of `read` calls per unchanged file in the current turn (cleared on
   *  write/edit) — nudges grep-first when a model re-reads a huge file 5+ times. */
  private readFileCountTurn = new Map<string, number>();
  /** Session 88 deep RCA P2-1: consecutive single-replacement `edit` streak on
   *  the same file without `replaceAll: true` — emits a lightweight tip at >=3. */
  private consecutiveSingleEditPath = "";
  private consecutiveSingleEditCount = 0;
  /** Wave 3 (P1-2): count of `read` calls per unchanged (file, startLine) window
   *  in the current turn (cleared on write/edit) — catches overlapping re-reads
   *  of the same code region (e.g. offset=500 limit=100 then offset=500 limit=50). */
  private readWindowCountTurn = new Map<string, number>();
  /** Phase 1c: the round-scoped guard state (failure streak, dup streak,
   *  churn breaker, R5 freeze sets, R7 budget ledger) lives in ONE owner —
   *  agent/round-guards.ts. Reset per turn in run(). */
  private roundGuards = new RoundGuards();
  /** R5 freeze set — owned by RoundGuards; exposed for the execToolCall
   *  freeze gate and the turn-start/green clears (same Set semantics). */
  private get frozenFiles(): Set<string> {
    return this.roundGuards.frozenFiles;
  }
  /** Mirror of the round-loop's lastRoundHadError — readable in execToolCall
   *  so error-driven edits to a verified file are NEVER blocked. */
  private lastRoundFailed = false;
  /** Mirror of `uiE2EPending` so live Web/Desktop UI fixes are NEVER blocked by
   *  FILE LOCKED or supervisor hard-stop while live UI verification is pending. */
  private uiE2EPendingTurn = false;

  /** Process lifecycle registry: ports this run SPAWNED via bash (start ""
   *  /B recipe, uvicorn, http.server…) → the registering command (used at
   *  kill time to verify the listener we are about to stop is OURS).
   *  Cleared at the start of every turn; still-listening owners are
   *  force-stopped at the end of the turn. */
  private spawnedPorts = new Map<number, string>();
  /** Package 13C: per-turn set of ASK approval keys already denied/timed out
   *  so identical retries fail immediately (0ms) instead of hanging 120s × N. */
  private deniedApprovalsTurn = new Set<string>();

  /** Package 13C (Agent-Spawned PID Sandbox): resolve numeric PIDs (> 4)
   *  actively listening on ports THIS agent spawned this turn (strictly
   *  excluding endpointPorts and verifying spawn ownership via cmdline). */
  private async resolveOwnedSpawnPids(): Promise<number[]> {
    if (process.platform !== "win32" || this.spawnedPorts.size === 0) return [];
    const runQuick = (cmd: string) =>
      new Promise<string>((resolve) => {
        execShell(cmd, { windowsHide: true, timeout: 5_000 }, (_err, stdout) =>
          resolve(String(stdout ?? "")),
        );
      });
    const netstat = await runQuick("netstat -ano -p tcp");
    if (!netstat.trim()) return [];
    const endpointSet = new Set(this.endpointPorts);
    const out = new Set<number>();
    for (const [port, registeredCommand] of this.spawnedPorts) {
      if (endpointSet.has(port)) continue;
      for (const pid of pidsListeningOnPort(netstat, port)) {
        if (!Number.isInteger(pid) || pid <= 4) continue;
        const cmdLine = (
          await runQuick(
            `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine"`,
          )
        ).trim();
        if (commandLineMatchesSpawn(cmdLine, registeredCommand)) {
          out.add(pid);
        }
      }
    }
    return [...out];
  }

  /** ENDPOINT-PORT SHIELD (live RCA 2026-11-12): the port the model endpoint
   *  itself listens on (parsed from baseURL). Two shields use it: the bash
   *  classifier REFUSES commands that would LISTEN on it, and the teardown
   *  registry never registers it (so it can never be force-stopped). */
  private get endpointPorts(): number[] {
    const p = endpointPort(this.cfg.baseURL);
    return p === null ? [] : [p];
  }

  /** SHADOW-GIT snapshot ledger (ROADMAP 0.1): mutating calls whose results
   *  LANDED are recorded here and flushed as ONE post-batch commit at the
   *  next round start (or turn teardown). Post-batch beats pre-batch: a
   *  commit always has content (even batch #1 on a clean workspace), and
   *  undo = `reset HEAD~1` back to exactly the pre-batch state. */
  private pendingSnapshotPaths: string[] = [];

  /** WIRE-PROTOCOL flag: native OpenAI tool_calls (non-streaming + tools:
   *  array) vs the proven <mtool> TEXT protocol. OPT-IN ONLY via config
   *  ("nativeTools": true) — gpt-oss now runs the SAME gemma architecture
   *  (text protocol, streaming, same system prompt) by user decision: the
   *  gemma architecture succeeded end-to-end, the native experiment kept
   *  clashing with KoboldCpp (leaks, parse failures, analysis burn). */
  private nativeTools: boolean;

  /** Model-TRAIT flag (gpt-oss/harmony family name): arms harmony-specific
   *  BEHAVIORAL guards — empty-round nudges, give-up challenges, advisory
   *  interception, verification enforcement, leak recovery, marker cleanup —
   *  in BOTH wire protocols. */
  private harmonyModel: boolean;

  /** Dedicated Gemma-family flag (Gemma 4 / Gemma 3): cleanly separated from
   *  harmonyModel while sharing the full autonomous supervisor guard suite. */
  private gemmaModel: boolean;

  /** Guard gate: native wire mode or harmony-family model. Cleanly separated from gemma. */
  private get harmonyFamily(): boolean {
    return (this.nativeTools || this.harmonyModel) && !this.gemmaModel;
  }

  /** Dedicated Gemma family getter (used for Gemma-specific prompt & channel decoding). */
  private get gemmaFamily(): boolean {
    return this.gemmaModel;
  }

  /** Unified autonomous supervisor guards — BEHAVIORAL layer (batching law,
   *  empty-round nudges, refusal challenges, advisory interceptor, verification
   *  enforcement, degenerate-write guards). DEEP AUDIT 2026-11-04 P1-1: these
   *  used to be gated to the harmony/gemma families, silently disarming the
   *  entire supervisor for the text-protocol flagship (Qwen) and explaining
   *  three of the four E2E residual gaps. Wire-PROTOCOL specifics (tel-syntax
   *  recovery, channel decoding) stay family-gated elsewhere — this layer is
   *  model-agnostic and now runs for every local model. */
  private get supervisorGuards(): boolean {
    return true;
  }

  /** How the LAST run() turn actually ended. The UI reports it honestly
   *  instead of a blanket "task completed" (live 18:45: the model died on an
   *  empty response mid-edit — file written, verification never ran — and the
   *  screen still said ✔ completed). Set on every early-return path in run(). */
  turnOutcome: "completed" | "empty-response" | "protocol-collapsed" | "verification-stalled" | "unverified" | "max-iterations" | "fatal" | "environment-stalled" = "completed";
  /** MISLABEL FIX (deep dive 2026-11-15): how the PREVIOUS turn really ended —
   *  consumed by rotateGoalAnchor so an aborted/unverified task is never
   *  promoted to the anchor's "COMPLETED TASKS (do not redo)" list. */
  private lastTurnCompleted = false;

  /* ── REALITY-ANCHORED COLLAPSE (E2E 02/11 lesson) ─────────────────────
   * R2 locked protocol-collapsed (the model kept claiming "done" and the
   * challenge budget ran out) while pytest on disk was 2/2 GREEN — the
   * decisive fix had landed BEFORE the collapse. The honest outcome is the
   * disk's, not the model's behavior: when a verification-class run PASSED
   * and NOTHING successfully mutated after it, a collapse at the end is a
   * summary failure, not a work failure → report completed (warned).
   * Failing ATTEMPTS don't invalidate the anchor (they never touched the
   * disk); only SUCCESSFUL write/edit calls do. */
  private roundCounter = 0;
  private lastToolRound = 0; // W2: roundCounter value at the last executed tool
  private w2Escalations = 0; // W2: force-action escalation count
  private lastGreenVerificationStep = -1;
  private editsAfterLastGreen = 0;

  // ADAPTIVE THINKING (المقترح أ — phase 2 wiring): armed ONLY behind
  // cfg.adaptiveThinking (default OFF — measured opt-in). The controller is
  // fed the per-round facts at the outcome-reconcile point; when it says
  // suppress AND the collapse ladder has not already armed this round's
  // one-shot, the agent arms suppressThinkingForNextRequest. OR semantics —
  // the adaptive path never CLEARS the ladder's arming.
  /** Unified Thinking Policy (Phase 3 — owns adaptive, red-phase, collapse-ladder & cap suppression). */
  private readonly thinkingPolicy = new ThinkingPolicy();
  private readonly phaseFsm = new AgentPhaseFSM();
  // GOAL ANCHOR V2 (معالجة انجراف الهدف — phase 1): armed ONLY behind
  // cfg.goalAnchorV2 (default OFF). Rotates the pinned objective to the
  // LATEST real user message per turn and keeps earlier tasks as a
  // COMPLETED TASKS line — multi-task sessions stop steering back to task 1.
  private goalAnchorState: GoalAnchorState = { ...INITIAL_GOAL_STATE };
  private get goalAnchorV2(): boolean {
    return this.cfg.goalAnchorV2 === true;
  }
  // OBJECTIVE GUARD (معالجة انجراف الهدف — phase 2): armed ONLY behind
  // cfg.objectiveGuard (default OFF). Extracts file/function names from the
  // user message, matches them against THIS turn's tool events, and on a
  // "completed" turn with zero evidence emits ONE warn (max 2 per session)
  // into the task ledger — no workspace rollback, no prompt-text changes.
  private objectiveLedger = new ObjectiveGuardLedger();
  private turnGuardTokens: string[] = [];
  private turnGuardEvents: ObjectiveGuardEvent[] = [];
  /** CHAT_ONLY / question turn — carries no "touch a file" claim → never judged. */
  private turnGuardChat = false;
  private get objectiveGuardOn(): boolean {
    return this.cfg.objectiveGuard === true;
  }
  /** Task ledger entries (read seam for the UI/tests). */
  getTaskLedger() {
    return this.objectiveLedger.entries;
  }
  private get adaptiveOn(): boolean {
    return this.cfg.adaptiveThinking === true;
  }

  /** STRUCTURED REFLECTION: arm the gate; the telemetry event fires once per
   *  arming transition (re-arms while already pending stay silent). */
  private armReflection(): void {
    if (!this.reflectionPending) {
      this.reflectionBlocks = 0;
      this.ui.reflectionTriggered?.();
    }
    this.reflectionPending = true;
  }

  /** The single lock point for protocol-collapsed — applies the reality
   *  upgrade when the verified state still reflects the disk. */
  private lockCollapsed(): void {
    if (this.lastGreenVerificationStep >= 0 && this.editsAfterLastGreen === 0) {
      this.turnOutcome = "completed";
      this.ui.warn(
        "⚠ protocol collapsed at the end — but the work was VERIFIED GREEN on disk (no changes after the passing run). Reported as completed.",
      );
      return;
    }
    this.turnOutcome = "protocol-collapsed";
  }

  /** Lock point for persistent failure-budget stops where the tool-call
   *  protocol itself remained valid (RCA 2026-11-30: never mislabel a
   *  debugging/verification stall as `protocol-collapsed`). */
  private lockStalled(): void {
    if (this.lastGreenVerificationStep >= 0 && this.editsAfterLastGreen === 0 && this.failedTestFilesTurn.size === 0) {
      this.turnOutcome = "completed";
      this.ui.warn(
        "⚠ failure guard stopped the turn — but the work was VERIFIED GREEN on disk (no changes after the passing run). Reported as completed.",
      );
      return;
    }
    this.turnOutcome = "verification-stalled";
  }

  /** set once the generation-cap probe has run (see probeGenerationCap) */
  private capProbed = false;

  /** REAL server context in tokens (from llama.cpp /props at boot, or parsed
   *  from a 400 exceed_context error). null = unknown → config char budget.
   *  RADICAL RCA (live 30/10 13:12): the agent budgeted 200k CHARS (~50k
   *  tokens) while the server had 16384 — compaction never engaged, the
   *  prompt grew to 18582 tokens and the server 400-killed a NEARLY DONE
   *  task (8 files written, tests passing). Token-aware budget fixes it. */
  private serverCtxTokens: number | null = null;
  private ctxBudgetWarned = false;
  /** ROADMAP 0.4/0.5 — estimator self-calibration: real prompt tokens (usage
   *  chunk) ÷ estimate, EMA-smoothed. Starts at 1; converges within a couple
   *  of rounds on any model/template. Clamped [0.5..4]. */
  /** Budget-correction factor: budget = (n_ctx − reserve) / tokCorrection.
   *  DEEP RCA (session1 13:55 fatal): the estimator UNDER-counted code/JSON
   *  transcripts by 20-30% (est 26k vs real 35k) — the session died on a 400
   *  before any usage sample could calibrate it. Start at 1.25 (assume the
   *  estimate is ~25% low, the code-heavy worst case: compaction firing early
   *  is always cheaper than a 400 mid-task); the live EMA below then steers
   *  this toward the server's REAL prompt counts. */
  private tokCorrection = 1.25;
  /** token estimate of the request about to be sent (set at the call site) */
  private lastEstTokens = 0;

  /** ROADMAP 1.1 — TASK STATE (the model's own plan-tool output). Stored on
   *  the Agent, persisted by the server beside the session file, and
   *  re-injected as [TASK STATE] into EVERY request after compaction — the
   *  structural fix for "the model forgot where it was". */
  taskState: { objective: string; files: string; nextStep: string; openIssue: string } | null = null;
  /** Session-scoped ground-truth ledger of files created/edited in THIS session
   *  (prevents post-compaction amnesia and isolates current-session files from
   *  unrelated leftover files in the workspace). */
  private sessionFiles = new Map<string, "created" | "edited">();
  /** Immutable summary of the user's primary task for this session — prevents
   *  a mid-session `plan` call on a sub-bug from erasing the real objective. */
  private primaryObjective = "";
  /** Package 21 Phase B: consecutive `plan` calls that produced zero state change. */
  private consecutivePlanNoOps = 0;
  private lastPlanStateSnap = "";
  private planSameStateCalls = 0;

  /** The [TASK STATE] anchor injected into every request ("" when unset). */
  private taskStateAnchor(): string {
    const s = this.taskState;
    if (!s || (!s.objective && !s.nextStep)) return "";
    const sessionFilesList =
      this.sessionFiles.size > 0
        ? `\nSESSION FILES ON DISK (do not recreate from scratch): ${renderSessionFiles(this.sessionFiles)}`
        : "";
    const contractMap =
      this.sessionFiles.size > 0
        ? buildSessionContractMap(this.sessionFiles, getCwd())
        : "";
    const contractBlock = contractMap ? `\n${contractMap}` : "";
    const primaryNote = this.goalAnchorV2
      ? this.primaryObjective
        ? `\nCURRENT TASK OBJECTIVE (the latest user message — the active goal): ${this.primaryObjective}` +
          ((n) => (n ? `\n${n}` : ""))(completedTasksNote(this.goalAnchorState.completed)) +
          ((n) => (n ? `\n${n}` : ""))(unfinishedTasksNote(this.goalAnchorState.unfinished ?? []))
        : ""
      : this.primaryObjective &&
          s.objective &&
          !this.primaryObjective.toLowerCase().includes(s.objective.toLowerCase().slice(0, 24)) &&
          !s.objective.toLowerCase().includes(this.primaryObjective.toLowerCase().slice(0, 24))
        ? `\nPRIMARY USER OBJECTIVE (must be fulfilled — never abandon this for unrelated files): ${this.primaryObjective}`
        : "";
    return (
      "[TASK STATE — maintained by your own plan tool; always align your next step with the user's primary task]\n" +
      `OBJECTIVE: ${s.objective}${primaryNote}\nFILES: ${s.files || "(none recorded)"}${sessionFilesList}${contractBlock}\n` +
      `NEXT STEP: ${s.nextStep || "(not set — decide now)"}\nOPEN ISSUE: ${s.openIssue || "(none)"}`
    );
  }

  getTaskState() {
    return this.taskState;
  }

  /** GOAL ANCHOR PERSISTENCE (final audit P1): the rotated anchor state
   *  (primary/completed/unfinished) lived only in RAM — a resumed session
   *  lost its orientation and re-derived the objective from the FIRST user
   *  message. The server sidecar persists it beside the session file. */
  getGoalAnchorState(): GoalAnchorState {
    return this.goalAnchorState;
  }
  setGoalAnchorState(s: { primary?: unknown; completed?: unknown; unfinished?: unknown }): void {
    const strList = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((t): t is string => typeof t === "string").slice(-8) : [];
    this.goalAnchorState = {
      primary: typeof s.primary === "string" && s.primary.trim() ? s.primary : null,
      completed: strList(s.completed),
      unfinished: strList(s.unfinished),
    };
    if (this.goalAnchorState.primary) this.primaryObjective = this.goalAnchorState.primary;
  }

  /* ── R4 (session RCA 10/11): auto-mark verified files as done ──────
   * The live session wrote 14 files, verified some, yet the task sidecar
   * stayed 100% "pending" — the model never updated its own plan, so the
   * resume anchor lied about progress. On a PASSING verification, files
   * written this turn are flipped to "done" in the model's own task state
   * (the server sidecar persists it). Best-effort: unknown formats and
   * non-pending statuses pass through untouched. */
  private relPlanKey(raw: string): string {
    return normalizePlanPath(raw, getCwd()).toLowerCase();
  }

  private updateTaskFileStatuses(paths: Iterable<string>, nextStatus: "created" | "edited" | "done"): boolean {
    const s = this.taskState;
    if (!s) return false;
    const rawTargets = [...paths]
      .map((p) => normalizePlanPath(p, getCwd()))
      .filter((p) => p && !p.startsWith(".sessions/") && !p.startsWith(".canagent/") && !isThrowawayScaffoldPath(p));
    if (!rawTargets.length) return false;
    const targetPairs = rawTargets.map((p) => ({ path: p, key: p.toLowerCase() }));
    const entries = parseCanonicalPlanFiles(s.files || "", getCwd());

    const baseCounts = new Map<string, number>();
    for (const e of entries) {
      const base = e.key.split("/").pop() || "";
      if (base) baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }

    let changed = false;
    const matchedTargets = new Set<string>();
    if (nextStatus === "done" && this.failedTestFilesTurn.size > 0) {
      for (const t of targetPairs) {
        this.failedTestFilesTurn.delete(t.key);
        for (const fk of [...this.failedTestFilesTurn]) {
          if (matchesPlanEntry(t.key, fk, baseCounts)) this.failedTestFilesTurn.delete(fk);
        }
      }
    }
    for (const e of entries) {
      const hit = targetPairs.find((t) => matchesPlanEntry(e.key, t.key, baseCounts));
      if (!hit) continue;
      matchedTargets.add(hit.key);
      if (e.status === nextStatus) continue;
      // RCA 2026-11-30: re-editing a previously verified file MUST downgrade it
      // back to `edited` (stale until re-verified) rather than staying green.
      if (nextStatus !== "edited" && isTerminalDoneStatus(e.status)) continue;
      e.status = nextStatus;
      changed = true;
    }

    // Auto-populate newly created/edited workspace files into the Task Plan when
    // the model omitted individual filenames (e.g. wrote only a folder placeholder
    // like `neural_network_studio/: pending`) or added extra helper files.
    if (nextStatus === "created" || nextStatus === "edited") {
      for (const t of targetPairs) {
        if (matchedTargets.has(t.key)) continue;
        if (entries.some((e) => e.key === t.key)) continue;
        entries.push({ path: t.path, key: t.key, status: nextStatus });
        changed = true;
      }
    }

    const allVerified =
      nextStatus === "done" &&
      entries.length > 0 &&
      entries.every((e) => isTerminalDoneStatus(e.status)) &&
      !this.reviewerIssueOpen &&
      this.failedTestFilesTurn.size === 0;
    if (allVerified) {
      if (s.openIssue) {
        s.openIssue = "";
        changed = true;
      }
      if (s.nextStep !== "All planned files verified") {
        s.nextStep = "All planned files verified";
        changed = true;
      }
    } else if (changed && (nextStatus === "created" || nextStatus === "edited")) {
      // Auto-advance stale initial nextStep (Session 88 RCA 2026-11-30) AND reset
      // "All planned files verified" immediately whenever any file is created or
      // edited afterward (80m session RCA TP#19: creating pytest.ini left nextStep
      // falsely showing "All planned files verified").
      const pendingEntry = entries.find((e) => e.status === "pending");
      const curNextLow = String(s.nextStep || "").toLowerCase();
      const wasAllVerified = curNextLow === "all planned files verified";
      const isGenericSetupStep = /^(?:explore workspace|create project structure|set ?up|initialize|start writing|install\b|building project \(\d+ files? created\))/i.test(curNextLow);
      const finishedMentioned = entries.some(
        (e) =>
          e.status !== "pending" &&
          (curNextLow.includes(e.key) || curNextLow.includes(e.key.split("/").pop() || "\0")),
      );
      if (pendingEntry && (finishedMentioned || wasAllVerified || isGenericSetupStep || !curNextLow)) {
        const nextLabel = `Create ${pendingEntry.path}`;
        if (s.nextStep !== nextLabel) s.nextStep = nextLabel;
      } else if (!pendingEntry && !s.openIssue && (finishedMentioned || wasAllVerified || (isGenericSetupStep && entries.length >= 2) || !curNextLow)) {
        const hasTestFile = entries.some((e) => this.isTestFileKey(e.key));
        const nextLabel = hasTestFile || wasAllVerified || finishedMentioned || !curNextLow
          ? "Run verification tests"
          : `Building project (${entries.length} files created)`;
        if (s.nextStep !== nextLabel) s.nextStep = nextLabel;
      }
    }
    if (changed) {
      s.files = formatCanonicalPlanFiles(entries);
      this.ui.taskPlanUpdated?.({ ...s });
    }
    return changed;
  }

  private markTaskFilesDone(paths: Iterable<string>): void {
    const changed = this.updateTaskFileStatuses(paths, "done");
    if (changed) {
      this.ui.toolStatus("plan: verified files auto-marked done");
    }
  }

  /** Extract workspace-relative file paths referenced directly in a command
   *  (e.g. `python dom_test.py`, `powershell -File dom_test.ps1`, `pytest tests/a.py`). */
  private extractCommandScriptKeys(cmd: string): string[] {
    const out: string[] = [];
    for (const m of String(cmd || "").matchAll(/["']?([^\s"'&|;]+\.(?:py|ps1|js|cjs|mjs|ts|tsx|sh|bat|cmd))["']?/gi)) {
      const k = this.relPlanKey(m[1]);
      if (k && !out.includes(k)) out.push(k);
    }
    return out;
  }

  private isScriptFileKey(key: string): boolean {
    return /\.(?:ps1|bat|cmd|sh)$/i.test(key);
  }

  private isTestFileKey(key: string): boolean {
    return /(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.py|dom_test\.[^/]+|runtests\.py|[^/]+\.(?:test|spec)\.[^/]+)$/i.test(key);
  }

  /** Reflect a real failing verification/script run in Task Plan so the UI never
   *  shows false green progress while tests/scripts are red. Marks failed test
   *  files (pytest, unittest, PowerShell/shell scripts) as `test-RED` and tracks
   *  them in `failedTestFilesTurn`. */
  private markTaskTestFailure(roundOutputs: string[], roundCalls: ParsedToolCall[] = []): void {
    const s = this.taskState;
    const joined = roundOutputs.join("\n");
    // Package 18 Phase B: scan line-by-line (never matching `\s+` across `\n`)
    // and ignore assertion/status lines so HTTP status codes (`assert ... == 201\nFAILED`)
    // are never misreported as `Tests failed: 201 FAILED`.
    const extractFailureSummary = (): string => {
      const lines = joined.split(/\r?\n/);
      for (const line of lines) {
        if (/\b(?:assert|status_code)\b|\bstatus\s*=/i.test(line)) continue;
        const mPytestBanner =
          /^\s*=+[^\n]*?\b([1-9]\d*[ \t]+(?:failed(?:,[ \t]*\d+[ \t]+passed)?|errors?))\b/i.exec(line);
        if (mPytestBanner) return mPytestBanner[1];
        const mSummary =
          /\b([1-9]\d*[ \t]+failed,[ \t]*\d+[ \t]+passed|[1-9]\d*[ \t]+(?:failed|errors?)(?=[ \t]+in\b|[ \t]*,)|Failed:[ \t]*[1-9]\d*|FAILED[ \t]*\([^)\n]{1,60}\))/i.exec(
            line,
          );
        if (mSummary) return mSummary[1];
      }
      const mErr =
        /(AssertionError[^\n]{0,120}|ModuleNotFoundError[^\n]{0,120}|ImportError[^\n]{0,120}|SyntaxError[^\n]{0,120})/i.exec(
          joined,
        );
      return mErr ? mErr[1] : "";
    };
    const rawSummary = extractFailureSummary();
    const failedFiles: string[] = [];
    for (const m of joined.matchAll(/FAILED\s+([^\s:]+?\.py)\b/g)) {
      const norm = normalizePlanPath(m[1], getCwd()).toLowerCase();
      if (norm && !failedFiles.includes(norm)) failedFiles.push(norm);
    }
    for (let i = 0; i < roundCalls.length; i++) {
      const c = roundCalls[i];
      const out = roundOutputs[i] ?? "";
      if (c.name === "bash" && typeof c.args.command === "string" && !verificationOutputOk(out)) {
        for (const k of this.extractCommandScriptKeys(c.args.command)) {
          if (!failedFiles.includes(k)) failedFiles.push(k);
        }
      } else if (c.name === "run_tests" && typeof c.args.path === "string" && !verificationOutputOk(out)) {
        const k = this.relPlanKey(c.args.path);
        if (k && !failedFiles.includes(k)) failedFiles.push(k);
      }
    }
    for (const f of failedFiles) this.failedTestFilesTurn.add(f);
    if (!s) return;
    let changed = false;
    const entries = parseCanonicalPlanFiles(s.files || "", getCwd());
    if (entries.length && failedFiles.length) {
      const baseCounts = new Map<string, number>();
      for (const e of entries) {
        const base = e.key.split("/").pop() || "";
        if (base) baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
      }
      for (const e of entries) {
        if (failedFiles.some((f) => matchesPlanEntry(e.key, f, baseCounts))) {
          if (e.status !== "test-RED") {
            e.status = "test-RED";
            changed = true;
          }
        }
      }
      if (changed) s.files = formatCanonicalPlanFiles(entries);
    }
    const cleanSummary = rawSummary ? rawSummary.replace(/\s+/g, " ").trim() : "";
    const nextIssue = cleanSummary ? `Tests failed: ${cleanSummary}` : "Verification failed";
    if (s.openIssue !== nextIssue) {
      s.openIssue = nextIssue;
      changed = true;
    }
    const fixStep = cleanSummary
      ? `Fix failing tests (${cleanSummary})`
      : "Fix failing verification";
    if (s.nextStep !== fixStep) {
      s.nextStep = fixStep;
      changed = true;
    }
    if (changed) {
      this.ui.taskPlanUpdated?.({ ...s });
    }
  }

  /* ── ROADMAP 2.4 — cloud rescue (opt-in, advice-mode) ─────────────
   * Called at the dead-round give-up sites. Max ONE per turn; any failure
   * returns null and the honest give-up proceeds untouched. The payload is
   * COMPACT by design: task + task state + symptom + last two error lines —
   * never the full conversation, never file contents. */
  private rescueUsed = false;
  /** Swappable for tests (same pattern as provider/spawnSubagent). */
  rescuer: Rescuer | null = null;
  private async tryCloudRescue(symptom: string): Promise<string | null> {
    if (this.rescueUsed || !rescueEnabled(this.cfg)) return null;
    this.rescueUsed = true;
    const round = this.history.filter((m) => m.role === "user" && !m.content.startsWith("[")).length;
    const recentErrors = this.history
      .slice(-8)
      .filter((m) => typeof m.content === "string" && (m.content.includes("ERROR:") || m.content.includes("<mresult tool=\"protocol\">")))
      .map((m) => m.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
      .filter((c) => c.length > 10)
      .slice(-2);
    const payload: RescuePayload = {
      task: this.turnUserText,
      taskState: this.taskState
        ? `objective: ${this.taskState.objective ?? ""} | next: ${this.taskState.nextStep ?? ""} | issue: ${this.taskState.openIssue ?? ""}`
        : "",
      symptom,
      recentErrors,
    };
    const rescuer = this.rescuer ?? createRescuer(this.cfg);
    const advice = await rescuer.rescue(payload, undefined);
    if (!advice) {
      this.ui.warn("☁ cloud rescue failed (offline / bad key?) — the turn will end honestly instead.");
      return null;
    }
    if (/^GIVE-UP:/i.test(advice)) {
      this.ui.warn("☁ cloud rescue verdict: " + advice.slice(0, 200));
      return null;
    }
    this.ui.warn(`☁ cloud rescue used (round ${round}) — model: ${this.cfg.fallback?.model} — continuing locally with its directive`);
    this.history.push({
      role: "user",
      content: `[cloud rescue — advisory from ${this.cfg.fallback?.model}] ${advice} ` +
        "Apply this directive NOW with a real tool call. Do not thank, quote, or discuss it." + langTail(this.history),
    });
    return advice;
  }

  setTaskState(s: { objective?: string; files?: string; nextStep?: string; openIssue?: string } | null): void {
    this.taskState = s && (s.objective || s.nextStep) ? { objective: s.objective ?? "", files: s.files ?? "", nextStep: s.nextStep ?? "", openIssue: s.openIssue ?? "" } : null;
  }
  clearTaskState(): void {
    this.taskState = null;
  }
  /** ROADMAP 1.1 — PLAN GATE state (see execToolCall) */
  private planGateBlocks = 0;
  private planGateOpen = false;
  private turnUserText = "";
  /* ── STRUCTURED REFLECTION GATE (ADR-003 gap #2): armed by a churn verdict
   * (3 same-file fails / 5 cross-file) — write/edit BLOCKED until a
   * qualifying REFLECTION text is deposited (isReflectionDeposit) or a green
   * verification lands. Reads/diagnostics stay open. ── */
  private reflectionPending = false;
  private reflectionBlocks = 0;
  /** Active round's live scanner (used by execToolCall to accept an inline
   *  REFLECTION: deposit written right before a mutating tool call in the SAME round). */
  private activeScanRef: RoundScanner | null = null;
  /** KV-cache hygiene (RCA 2026-11-23): only rebuild the system prompt's
   *  workspace map on turn start or after structural file creation/compaction
   *  so pure read/bash/in-place edit rounds never invalidate history[0]'s prefix. */
  private wmapDirty = true;
  /** FULL-SUITE THROTTLE (T4): untargeted test-suite bash runs this turn —
   *  the 2nd+ run appends a targeted-iteration economy note to the result. */
  private fullSuiteRuns = 0;

  /** ROADMAP 1.5 — AGENT MODE (OpenCode pattern): "build" = full access,
   *  "plan" = read-only exploration (writes/edits/pyrun blocked, bash always
   *  asks). Session-scoped; defaults to build for a safer boot. */
  mode: "build" | "plan" = "build";
  setMode(m: "build" | "plan"): void {
    const next = m === "plan" ? "plan" : "build";
    if (next !== this.mode) this.wmapDirty = true;
    this.mode = next;
  }

  /** Prompt budget in TOKENS (ROADMAP 0.4): the server's REAL n_ctx minus a
   *  generation reserve. The reserve = requested max generation capped at 30%
   *  of the context — Kobold clamps generation to the remaining space, but
   *  its "max_length near max_context_length" warning (and prompt truncation)
   *  fires when prompt+max_tokens nears n_ctx, so the room must be REAL. */
  private tokenBudget(): number {
    // COMPACTION PRESSURE TEST (bench 0, 2026-11-14): cfg.ctxTokensOverride
    // (AGENT_CTX_TOKENS, test-only) replaces the probed n_ctx — the agent
    // BUDGETS as if the window were tiny while the real server keeps its full
    // context, forcing Tier1/Tier2 compaction to fire deterministically.
    // CONTEXT TOKENS (2026-11-23): user-configured contextTokens (total window
    // in tokens) uses the SAME reserve formula as probed n_ctx. When BOTH a
    // local server's probed n_ctx and a manual contextTokens exist, clamp with
    // Math.min so a leftover 128k cloud setting never 400-crashes a 32k local
    // server while still letting the user cap a local server lower.
    const userCtx =
      typeof this.cfg.contextTokens === "number" && Number.isFinite(this.cfg.contextTokens) && this.cfg.contextTokens >= 1024
        ? Math.floor(this.cfg.contextTokens)
        : null;
    const probedCtx = this.serverCtxTokens;
    // Session 88 deep RCA P1-2: when auto-probed on a local endpoint (Context size = 0 / auto)
    // whose server n_ctx exceeds 40K (e.g. 64K-128K llama.cpp), soft-cap the working compaction
    // window at 40,960 tokens (~28K-31K prompt tokens after reserve) so quantized local models
    // compact cleanly instead of degrading at 45K+ tokens / 200+ noisy messages. Explicit user
    // `contextTokens` and `ctxTokensOverride` are always respected verbatim.
    const LOCAL_AUTO_SOFT_CAP = 40_960;
    const autoLocalCtx =
      probedCtx && !userCtx && isLocalEndpoint(this.cfg.baseURL)
        ? Math.min(probedCtx, LOCAL_AUTO_SOFT_CAP)
        : probedCtx;
    const effectiveCtx =
      this.cfg.ctxTokensOverride ??
      (probedCtx && userCtx ? Math.min(probedCtx, userCtx) : (autoLocalCtx ?? userCtx));
    if (!effectiveCtx) {
      // no ctx knowledge yet → approximate the legacy config char limit (latinish 4)
      return Math.max(1024, Math.floor(this.cfg.contextCharLimit / 4));
    }
    // static margin: the chat-template framing + native tools schema are NOT
    // in any message content — the estimator cannot see them (~1.2k tokens).
    // DEEP AUDIT P2-2: the reserve must cover the REAL generation cap of the
    // WORST round type — max(maxTokens, min(maxTokens, nativeMaxTokens ?? 8192))
    // — not nativeMaxTokens alone (a 8192 native gen on a 16k ctx overflowed
    // n_ctx: converged prompt + 8192 > 16384). Clamped to half the context so
    // a pathological maxTokens can never fully starve the prompt side.
    const genCap = Math.max(
      this.cfg.maxTokens ?? 0,
      Math.min(this.cfg.maxTokens ?? Number.POSITIVE_INFINITY, this.cfg.nativeMaxTokens ?? 8192),
    );
    const reserve = Math.max(1024, Math.min(genCap, Math.floor(effectiveCtx * 0.5))) + 1200;
    // SELF-CALIBRATION (live 31/10: the estimator under-counted the template
    // + schema overhead and a 400 still killed a fat session) — every round
    // compares the REAL prompt_tokens (usage chunk) against the estimate and
    // steers an EMA correction: budget = raw / correction.
    return Math.max(1024, Math.floor((effectiveCtx - reserve) / this.tokCorrection));
  }

  getServerCtxTokens(): number | null {
    return this.serverCtxTokens;
  }

  /** Boot & reconnect probe (llama.cpp `/props` + KoboldCpp `/api/extra/true_max_context_length`):
   *  discovers the server's real `n_ctx` so token budgeting is accurate from
   *  round 1 without waiting for a 400 context-exceed error.
   *  `force=true` refreshes the cached value (e.g. after baseURL/model change). */
  probeServerContext(force = false): void {
    void this.probeServerContextAsync(8000, force);
  }

  /** Fast localhost-only probe awaited before the first chat round when boot
   *  probe ran before the user launched their local model server (.bat).
   *  Skips remote cloud hosts immediately (0ms overhead on cloud APIs). */
  async probeServerContextLocal(timeoutMs = 1200): Promise<number | null> {
    if (this.serverCtxTokens) return this.serverCtxTokens;
    try {
      const h = new URL(this.cfg.baseURL).hostname.toLowerCase();
      const local =
        h === "localhost" || h === "::1" || h.endsWith(".local") ||
        /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
        !h.includes(".");
      if (!local) return null;
    } catch {
      return null;
    }
    return this.probeServerContextAsync(timeoutMs, false);
  }

  private async probeServerContextAsync(timeoutMs: number, force: boolean): Promise<number | null> {
    const base = this.cfg.baseURL.replace(/\/+$/, "");
    const root = base.replace(/\/v1$/i, "");
    const applyCtx = (nctx: number) => {
      if (nctx >= 1024 && (force || !this.serverCtxTokens)) {
        if (this.serverCtxTokens !== nctx) this.compactPin = null;
        this.serverCtxTokens = nctx;
        if (nctx < 20000 && !this.ctxBudgetWarned) {
          this.ctxBudgetWarned = true;
          this.ui.warn(`⚠ server context = ${nctx} tokens — prompts are auto-budgeted to fit (compaction active). For large projects raise the server's context size (-c).`);
        }
        return true;
      }
      return false;
    };
    // 1. Try KoboldCpp's `/api/extra/true_max_context_length`
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const r = await fetch(root + "/api/extra/true_max_context_length", { signal: ctl.signal });
      clearTimeout(timer);
      if (r.ok) {
        const j = (await r.json()) as { value?: number };
        if (applyCtx(Number(j?.value) || 0)) return this.serverCtxTokens;
      }
    } catch { /* not KoboldCpp — try llama.cpp /props */ }
    // 2. Try llama.cpp `/props` (both root and /v1-prefixed)
    for (const url of [root + "/props", base + "/props"]) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        const r = await fetch(url, { signal: ctl.signal });
        clearTimeout(timer);
        if (!r.ok) continue;
        const j = (await r.json()) as { default_generation_settings?: { n_ctx?: number }; model?: { n_ctx_train?: number } };
        const nctx = Number(j?.default_generation_settings?.n_ctx) || Number(j?.model?.n_ctx_train) || 0;
        if (applyCtx(nctx)) return this.serverCtxTokens;
      } catch { /* unreachable — budget falls back to config */ }
    }
    return this.serverCtxTokens;
  }

  /** Generation-cap probe (radical RCA, live-proven 29/10 21:5x): KoboldCpp's
   *  OpenAI adapter clamps generation to the REMAINING context space. Two
   *  live-proven causes: (a) UI "defaultgenamt"/Max-Tokens below ~1200 —
   *  starves gpt-oss's analysis; (b) a LONG-RUNNING server whose internal
   *  context filled up (4h of agent work on 24576 → only ~867 tokens left
   *  for new generation, shrinking further). Probe measures the real cap;
   *  called at server boot and on the first length-cut. */
  probeGenerationCap(): void {
    if (this.capProbed) return;
    this.capProbed = true;
    void (async () => {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 150_000);
        const choice = await createProvider(this.cfg).chat(
          [{ role: "user", content: "Count from 1 to 400, one number per line, nothing else." }],
          ctl.signal,
        );
        clearTimeout(timer);
        const nums = (choice.content.match(/(\d+)/g) || []).map(Number);
        const last = nums.length ? nums[nums.length - 1] : 0;
        if (last > 0 && last < 250) {
          const est = Math.round(last * 4.2); // 208 reached ≈ 876 tokens (live ratio)
          this.ui.warn(
            `🚨 direct measurement: server allows only ~${est} generation tokens (model reached number ${last} of 400). ` +
            `Likely causes: Kobold's internal context filled after hours of work — or Max Tokens/Default Gen Amt below 4096. ` +
            `Fix: restart KoboldCpp (resets context). If it recurs fast: raise --contextsize or defaultgenamt.`,
          );
        }
      } catch { /* probe failed — never disturb the running turn */ }
    })();
  }

  constructor(private cfg: Config, private ui: AgentUi) {
    this.provider = createProvider(cfg);
    this.tools = new Map(TOOLS.map((t) => [t.spec.name, t]));
    // internal dispatch target for recovered model attempts (never advertised)
    this.tools.set(pyrunTool.spec.name, pyrunTool);
    this.pluginHost = new PluginHost(projectRoot());
    this.harmonyModel = /\b(gpt-oss|harmony)\b/i.test(cfg.model);
    this.gemmaModel = isGemmaModel(cfg.model);
    this.nativeTools = Agent.resolveWireMode(cfg, this.harmonyModel, this.gemmaModel);
    this.resetHistory();
    this.wireWorkflowPermissionGate();
    // A2 — fire the system-env probe NOW so it overlaps the user's first
    // typing time; the first round's await hits the in-flight/cached promise.
    void this.ensureSysEnv();
  }

  /** F1 (production hardening 2026-11-11): workflow subagents ride the SAME
   *  permission gates as the main loop. Approving a workflow SCRIPT is not
   *  blanket consent for every mutating call its subagents issue — until this
   *  gate existed, a subagent's execCall never consulted spec.needsPermission
   *  and its ctx approved everything. Semantics mirror execToolCall's gate:
   *  config "deny" → refused, "ask" → the SAME approval UI, "allow" → allowed;
   *  a safety-classifier escalation (bashguard ask-verdict, AGENTS.md memory
   *  guard) asks EVEN under "allow". Wired from the Agent so the server AND
   *  the TUI entry points inherit it — configure() merges partial options, so
   *  the entry points' later configure calls never overwrite this. */
  private wireWorkflowPermissionGate(): void {
    const gate: WorkflowPermissionGate = async ({ permKey, toolName, args, reason }) => {
      if (reason) {
        // classifier escalation: ALWAYS an explicit user decision
        return this.ui.approveTool(permKey, { name: toolName, args: { ...args, _safety_reason: reason } });
      }
      // ROADMAP 1.5 parity: bash ALWAYS asks in plan mode, config aside.
      // `?? "ask"` (F10): a hand-built/stale config missing a key (mcp) asks.
      const mode = this.mode === "plan" && permKey === "bash" ? "ask" : (this.cfg.permissions[permKey] ?? "ask");
      if (mode === "deny") return false;
      if (mode === "ask") return this.ui.approveTool(permKey, { name: toolName, args });
      return true;
    };
    workflowEngine.configure({ permissionGate: gate });
  }

  /** A2 — cached per workspace: probes once, re-probes only when the
   *  workspace root changes. Never throws. */
  private sysEnv: SysEnv | null = null;
  private sysEnvCwd = "";
  private async ensureSysEnv(): Promise<SysEnv | null> {
    const cwd = getCwd();
    if (this.sysEnv && this.sysEnvCwd === cwd) return this.sysEnv;
    try {
      this.sysEnv = await probeSystemEnv(cwd);
      this.sysEnvCwd = cwd;
    } catch {
      this.sysEnv = null; // environment awareness is best-effort, never fatal
    }
    return this.sysEnv;
  }

  /** PLUGIN SYSTEM — one-shot load of MCP plugin tools + skills before the
   *  first round. Registered into the SAME tool registry as the built-ins,
   *  so execToolCall guards/permissions/snapshots apply unchanged. Lazy
   *  (called at the top of run()) because the MCP handshake is async and
   *  the constructor must stay sync. Best-effort: a plugin failure never
   *  blocks a turn — the agent continues with built-ins only.
   *  EXPLICIT OPT-IN: production configs always carry `plugins` (loadConfig
   *  deep-merges the defaults). A bare cfg — unit tests build the Agent
   *  from partial objects — must behave EXACTLY like the pre-plugin engine:
   *  no MCP children, no extra tools, no prompt changes. */
  /** PANEL/BOOT LOADER (2026-11-05): the plugin host used to start lazily on
   *  the first run() — so the side-panel browser (and any plugin tool) was
   *  DEAD until the user sent the first task. The server now calls this at
   *  boot. Idempotent; safe under the busy guard. */
  async loadPluginsNow(): Promise<void> {
    await this.ensurePlugins();
  }

  private async ensurePlugins(): Promise<void> {
    if (this.pluginsLoaded) return;
    this.pluginsLoaded = true;
    const pcfg = this.cfg.plugins;
    if (!pcfg) return;
    try {
      // F10: the plugin-server FIRST-RUN identity gate rides the SAME
      // approval UI as every other permission. Approved identities persist
      // into plugins.approvedServers (config) — an edited command re-asks.
      await this.pluginHost.start(pcfg, getCwd(), (m) => this.ui.warn(m), this.cfg, async (info) => {
        const ok = await this.ui.approveTool("mcp", {
          name: `mcp:${info.plugin}`,
          args: {
            command: [info.command, ...info.args].join(" "),
            _safety_reason:
              `first run of this plugin server (identity ${info.identity}) — it spawns with your user privileges. ` +
              `Approve once; changing the command asks again.`,
          },
        });
        if (ok) {
          const approved = Array.from(new Set([...(this.cfg.plugins?.approvedServers ?? []), info.identity]));
          this.cfg = { ...this.cfg, plugins: { ...this.cfg.plugins, approvedServers: approved } } as Config;
          saveConfigPartial({ plugins: { ...this.cfg.plugins } } as Partial<Config>);
        }
        return ok;
      });
      for (const t of this.pluginHost.tools) {
        if (!this.tools.has(t.spec.name)) this.tools.set(t.spec.name, t);
        this.pluginToolNames.add(t.spec.name);
      }
    } catch (err) {
      this.ui.warn(`⚠ plugins: load failed (continuing without) — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Live plugin reload (settings panel): kill MCP children, drop every
   *  plugin-registered tool, and re-arm lazy loading — the next run()
   *  re-ensures and the per-round system-prompt rebuild picks the change up
   *  with ZERO restarts. The server 409-busy-guards before calling this. */
  async reloadPlugins(): Promise<void> {
    const old = this.pluginHost;
    this.pluginHost = new PluginHost(projectRoot());
    for (const n of this.pluginToolNames) this.tools.delete(n);
    this.pluginToolNames.clear();
    this.pluginsLoaded = false;
    try {
      await old.shutdown();
    } catch { /* children may already be gone */ }
  }

  /** UNIFIED WIRE-MODE RESOLUTION:
   *  ALL models use OpenAI-standard NATIVE `tool_calls` (`tools` schema) by
   *  default (`cfg.nativeTools !== false`). Setting `cfg.nativeTools === false`
   *  explicitly opts into the legacy `<mtool>` text protocol (for older servers
   *  without `--jinja` / tool support and legacy text-protocol tests). */
  static resolveWireMode(cfg: Config, _harmonyModel = false, _gemmaModel = false): boolean {
    return cfg.nativeTools !== false;
  }

  /** Unified model-family + wire-protocol resolver (used by Agent and Subagent). */
  static resolveModelProtocol(cfg: Config): { harmonyModel: boolean; gemmaModel: boolean; nativeTools: boolean } {
    const harmonyModel = /\b(gpt-oss|harmony)\b/i.test(cfg.model);
    const gemmaModel = isGemmaModel(cfg.model);
    const nativeTools = Agent.resolveWireMode(cfg, harmonyModel, gemmaModel);
    return { harmonyModel, gemmaModel, nativeTools };
  }

  setConfig(cfg: Config) {
    const endpointOrModelChanged = this.cfg.baseURL !== cfg.baseURL || this.cfg.model !== cfg.model;
    const ctxChanged = this.cfg.contextTokens !== cfg.contextTokens || this.cfg.contextCharLimit !== cfg.contextCharLimit;
    this.cfg = cfg;
    this.provider = createProvider(cfg);
    if (endpointOrModelChanged) {
      this.serverCtxTokens = null;
      this.ctxBudgetWarned = false;
      this.compactPin = null;
    } else if (ctxChanged) {
      this.compactPin = null;
    }
    const wasNative = this.nativeTools;
    this.harmonyModel = /\b(gpt-oss|harmony)\b/i.test(cfg.model);
    this.gemmaModel = isGemmaModel(cfg.model);
    this.nativeTools = Agent.resolveWireMode(cfg, this.harmonyModel, this.gemmaModel);
    if (wasNative !== this.nativeTools) {
      this.compactPin = null;
      if (this.history[0]?.role === "system") {
        this.history[0].content = this.buildSystemPrompt();
      }
    }
  }

  /** System prompt builder — dedicated Gemma prompt for Gemma family,
   *  Harmony prompt + scratchpad for Harmony family, or classic text prompt,
   *  + the workspace's AGENTS.md project memory (ROADMAP 1.3) + the live
   *  WORKSPACE MAP (ROADMAP 1.4). */
  private buildSystemPrompt(): string {
    const memory = readAgentsMemory(getCwd());
    const map = buildWorkspaceMap(getCwd(), this.sessionFiles);
    // A2 — probed system environment (OS/shell/python/git): the first round
    // knows the platform instead of failing into it. Empty until the probe
    // resolves (best-effort, never blocks a round for long).
    const envSection = this.sysEnv ? formatSysEnv(this.sysEnv) : "";
    // ROADMAP 1.5: the mode contract rides INSIDE the system prompt — the
    // model must know it cannot mutate anything in plan mode.
    const modeSection =
      this.mode === "plan"
        ? "\n\n# MODE: PLAN (READ-ONLY)\nYou are in PLAN mode: file writes/edits and command execution are DISABLED. " +
          "Explore, read, analyze and update your task state with the plan tool; produce an implementation plan for the user. " +
          "Do not attempt write/edit/bash/pyrun calls — they are blocked and waste the user's time."
        : "";
    // PLUGIN SYSTEM: skill discovery rides with the prompt (name + one-line
    // description only — the full SKILL.md loads on demand via the `skill`
    // tool); plugin MCP tools join the legacy text prompt's tool list (the
    // native wire carries them through the API `tools` array instead).
    const skillsSection = this.pluginHost.skills.discoveryLine();
    const subMode = this.cfg.subagents?.mode ?? "explorer";
    const subagentsSection =
      subMode === "parallel"
        ? "\n\n# SUBAGENTS (PARALLEL MODE ENABLED)\n" +
          "- After editing 2 or more files, call `review` ONCE before your final summary so an impartial fresh context checks your diff and tests.\n" +
          "- Use `spawn_workers` ONLY when a task naturally splits into 2-3 independent coding slices (e.g. backend + UI + tests); each worker runs in an isolated git worktree, then you review, merge, and run final tests."
        : subMode === "sequential"
          ? "\n\n# SUBAGENTS (SEQUENTIAL MODE ENABLED)\n" +
            "- After editing 2 or more files, call `review` ONCE before your final summary so an impartial fresh context checks your diff and tests."
          : "";
    const pluginTools = [...this.pluginHost.tools];
    // Honest disabled-plugin capability notice (P2, RCA 2026-11-30): if the
    // active request asks for web/browser or desktop GUI testing while the
    // corresponding native plugin is disabled in Settings (plugins.allow),
    // surface a concise 1-line note so the model adapts honestly instead of
    // silently working blind.
    const latestReq = lastRealUserText(this.history);
    const missingPluginNotes: string[] = [];
    if (
      !this.tools.has("browser_navigate") &&
      /\b(?:browser|web\s*app|frontend|webpage|html|localhost:\d+|127\.0\.0\.1:\d+)\b|متصفح|موقع|صفحة\s+ويب/i.test(latestReq)
    ) {
      missingPluginNotes.push(
        "- NOTE: native `browser` plugin is disabled in Settings (`plugins.allow`); verify web apps via local HTTP/curl or Playwright CLI, or ask the user to enable the `browser` plugin.",
      );
    }
    if (
      !this.tools.has("computer_tree") &&
      /\b(?:desktop\s+(?:app|gui)|tkinter|customtkinter|pyqt|pyside|gui\s+test|computer\s+use)\b|واجهة\s+التطبيق|سطح\s+المكتب/i.test(latestReq)
    ) {
      missingPluginNotes.push(
        "- NOTE: native `computer` plugin is disabled in Settings (`plugins.allow`); verify GUI apps via headless/widget instantiation tests, or ask the user to enable the `computer` plugin.",
      );
    }
    const pluginGapSection = missingPluginNotes.length ? "\n\n# PLUGIN AVAILABILITY\n" + missingPluginNotes.join("\n") : "";
    if (this.gemmaFamily) {
      const base = this.nativeTools
        ? gemmaSystemPrompt(getCwd(), new Date().toDateString())
        : systemPrompt(getCwd(), new Date().toDateString(), pluginTools);
      return base + envSection + pluginGapSection + memory + map + skillsSection + subagentsSection + modeSection + GEMMA_THOUGHT_TAIL;
    }
    const base = this.nativeTools
      ? nativeSystemPrompt(getCwd(), new Date().toDateString())
      : systemPrompt(getCwd(), new Date().toDateString(), pluginTools);
    // LIVE 10/11 (calculator session RCA): an English request into a restored
    // all-Arabic history produced ARABIC narration from round 1 — the model
    // followed the DOMINANT history language, not the user's. The law now
    // rides INSIDE the system prompt every round (langTail keys on the last
    // real user message), not only on harness notices.
    return (this.harmonyModel
      ? base + HARMONY_PLAN_SECTION + envSection + pluginGapSection + memory + map + skillsSection + subagentsSection + modeSection
      : base + envSection + pluginGapSection + memory + map + skillsSection + subagentsSection + modeSection) +
      "\n\n# LANGUAGE LAW (refreshed every round — overrides ALL other signals)" + langTail(this.history);
  }

  /** OpenAI `tools:` array generated from the real tool specs, so harmony
   *  models call tools BY NAME with the right argument schema. */
  /** ROADMAP 2.3 — spawn the read-only research subagent for the explore
   *  tool. Instance method so tests can script it without a real model. */
  spawnSubagent(task: string, status?: (msg: string) => void, signal?: AbortSignal) {
    return createSubagent({ cfg: this.cfg, task, cwd: getCwd(), signal, onStatus: status }).run();
  }

  spawnReviewer(focus: string, status?: (msg: string) => void, signal?: AbortSignal) {
    const changedFiles = [...this.filesWrittenTurn].map((p) => this.relPlanKey(p)).filter(Boolean);
    const uiInfo = detectAppSurface(this.filesWrittenTurn, getCwd());
    const hasComputer = this.tools.has("computer_window");
    const hasBrowser = this.tools.has("browser_navigate");
    const uiStatusNote =
      uiInfo.surface !== "none"
        ? `\n\n[Live UI E2E Status: app_surface=${uiInfo.surface} (${uiInfo.entryFile}), live_ui_verified=${this.uiGate.isSatisfied(uiInfo.surface, hasComputer, hasBrowser) ? "YES" : "NO — flag ISSUES FOUND if live UI launch/rendering was not verified"}]`
        : "";
    return createReviewerSubagent({
      cfg: this.cfg,
      focus: focus + uiStatusNote,
      cwd: getCwd(),
      changedFiles,
      recentDiffs: this.turnDiffs,
      signal,
      onStatus: status,
    }).run();
  }

  runContractPlanner(task: string, signal?: AbortSignal): Promise<string | null> {
    const wsMap = buildWorkspaceMap(getCwd(), this.sessionFiles);
    return createContractPlanner({
      cfg: this.cfg,
      task,
      workspaceMap: wsMap,
      cwd: getCwd(),
      signal,
      onStatus: (msg) => this.ui.toolStatus(msg),
    }).run();
  }

  spawnParallelWorkers(tasks: ParallelWorkerTask[], status?: (msg: string) => void, signal?: AbortSignal) {
    return runParallelWorkers({ cfg: this.cfg, cwd: getCwd(), tasks, signal, onStatus: status });
  }

  private probeSmartWorkspace(cwd: string): { isPython: boolean; isLargeCode: boolean } {
    return probeSmartWorkspace(cwd);
  }

  private toolSchemas(): object[] {
    const argSchema = (k: string, desc: string): Record<string, unknown> => {
      if (/\barray of arrays\b/i.test(desc)) {
        return { type: "array", items: { type: "array", items: { type: "string" } }, description: desc };
      }
      if (/\barray of\s*\{/i.test(desc)) {
        return { type: "array", items: { type: "object" }, description: desc };
      }
      if (/\barray of\b/i.test(desc)) {
        return { type: "array", items: { type: "string" }, description: desc };
      }
      if (/^(?:depth|offset|limit|timeout|from|to|port|ready_timeout_ms)$/i.test(k) || /\binteger\b/i.test(desc)) {
        return { type: "integer", description: desc };
      }
      if (/^(?:replaceAll|append|allow_full|full|includeHidden)$/i.test(k) || /\bboolean\b/i.test(desc) || /^true\s*=/i.test(desc)) {
        return { type: "boolean", description: desc };
      }
      return { type: "string", description: desc };
    };
    const hideWorkflows = this.cfg.plugins?.workflowsEnabled !== true;
    const subMode = this.cfg.subagents?.mode ?? "explorer";
    const hideReview = subMode === "explorer" && !dualRolePreDeliveryReviewEnabled(this.cfg);
    const hideWorkers = subMode !== "parallel";
    const inPlanMode = this.mode === "plan";
    const smartMode = (this.cfg.toolProfile ?? "smart") === "smart";
    const smartHidden = new Set<string>();
    if (smartMode) {
      // Redundant / specialized tools stay registered in `this.tools` for direct
      // invocation, while omitted from default wire schemas to cut token overhead
      // and sharpen tool selection on smaller local models.
      smartHidden.add("list");
      smartHidden.add("research");
      smartHidden.add("snap_diff");
      smartHidden.add("worktree");
      const probe = this.probeSmartWorkspace(getCwd());
      if (!probe.isPython) smartHidden.add("pyrun");
      if (!probe.isLargeCode) {
        smartHidden.add("ast_read");
        smartHidden.add("find_symbol");
        smartHidden.add("find_references");
      }
    }
    return [...this.tools.values()]
      .filter((t) =>
        !t.spec.internal &&
        (!inPlanMode || !PLAN_MODE_BLOCKED_TOOLS.has(t.spec.name)) &&
        (!hideWorkflows || !WORKFLOW_LIFECYCLE_TOOLS.has(t.spec.name)) &&
        (!hideReview || t.spec.name !== "review") &&
        (!hideWorkers || t.spec.name !== "spawn_workers") &&
        !smartHidden.has(t.spec.name),
      )
      .map((t) => ({
      type: "function",
      function: {
        name: t.spec.name,
        description: t.spec.description,
        // plugin (MCP) tools carry the REAL JSON Schema from the plugin
        // server — forwarded raw; built-ins keep the derived schema
        parameters: t.spec.jsonSchema
          ? t.spec.jsonSchema
          : {
          type: "object",
          properties: Object.fromEntries(
            Object.entries(t.spec.parameters).map(([k, desc]) => [k, argSchema(k, desc)]),
          ),
          // only non-optional spec params are required (marking optional params
          // like bash `timeout` or edit `replaceAll` as required forces strict
          // tool-call models like Gemma 4 to invent values like timeout:10)
          required: Object.entries(t.spec.parameters)
            .filter(([, desc]) => !/\boptional\b/i.test(desc))
            .map(([k]) => k),
        },
      },
    }));
  }

  /** gpt-oss wages its OWN trained tool vocabulary (live-observed): names glued
   *  to channel tokens ("functions.writecommentary", "writecommentary"),
   *  a unix-flavored bash shape ({"cmd":["bash","-lc","pytest -q"]}), and the
   *  built-in apply_patch format. Normalize EVERYTHING we can before executing
   *  so the model's work lands — the model also IGNORES our error feedback on
   *  raw arg-name mismatches, so fixing at THIS layer beats another warning. */
  private normalizeNativeCall(tc: NativeToolCall): Array<{ call: ParsedToolCall; native: NativeToolCall }> {
    let name = (tc.name || "")
      .replace(/^functions\./i, "")
      .replace(/^tools?\./i, "")
      .replace(/(commentary|analysis)$/i, "")
      .trim();
    // trained-env namespace (see extractHarmonyTel): repo_browser.bash → bash
    if (name.includes(".") && !this.tools.has(name)) {
      const seg = name.split(".").pop() ?? "";
      const segAliased = aliasNativeName(seg);
      if (this.tools.has(seg) || this.tools.has(segAliased)) name = segAliased;
    }
    const args: Record<string, unknown> = { ...(tc.args ?? {}) };
    // foreign tool vocabulary → real tools (live: `functions.search` …)
    name = aliasNativeName(name);
    const aliases: Array<[string, string]> = [
      ["cmd", "command"], ["script", "command"], ["command_line", "command"],
      ["file_path", "path"], ["filename", "path"], ["file", "path"], ["target", "path"],
      ["query", "pattern"], ["regex", "pattern"], ["needle", "pattern"],
      ["glob", "include"],
    ];
    for (const [from, to] of aliases)
      if (args[from] !== undefined && args[to] === undefined) args[to] = args[from];
    // argv-style command (["bash","-lc","…"]) → the inner command string
    // (CanAgent runs commands under Windows cmd.exe directly — no bash prefix)
    if (Array.isArray(args.command)) {
      const parts = (args.command as unknown[]).map(String);
      const inner =
        parts.length >= 3 && /^(bash|sh|zsh|fish)$/i.test(parts[0]) && /^(-lc|-c)$/i.test(parts[1])
          ? parts.slice(2).join(" ")
          : parts.join(" ");
      // POSIX heredoc riding INSIDE the argv (native wire mode path) — same
      // lift contract as the tel JSON path above.
      const heredocBody = pythonHeredocBody(inner);
      if (heredocBody) {
        return [
          {
            call: { name: "pyrun", args: { code: heredocBody } },
            native: { ...tc, name: "pyrun", args: { code: heredocBody } },
          },
        ];
      }
      args.command = inner;
    }
    // built-in apply_patch → lift to real write/edit calls (it also arrives
    // mislabeled: {"name":"write","args":{"path"…,"patch":"*** Begin Patch…"}})
    if (name === "apply_patch" || name === "apply-patch" || name === "patch" ||
        (typeof args.patch === "string" && String(args.patch).includes("Begin Patch") && args.content === undefined)) {
      if (typeof args.patch === "string") {
        const lifted = parseApplyPatch(String(args.patch));
        if (lifted.length) return lifted.map((call, i) => ({
          call,
          native: i === 0 ? tc : { ...tc, id: `${tc.id}_x${i}` },
        }));
        name = "apply_patch"; // unparseable → unknown-tool feedback path
      } else name = "apply_patch";
    }
    return [{ call: { name: name || "unknown", args }, native: tc }];
  }

  resetHistory() {
    this.sessionFiles.clear();
    this.primaryObjective = "";
    this.goalAnchorState = { ...INITIAL_GOAL_STATE };
    this.objectiveLedger = new ObjectiveGuardLedger();
    // CROSS-SESSION LEDGER FIX: the Tier-2 compaction ledger belongs to the
    // conversation that built it — carrying it into a fresh/restored session
    // would inject the PREVIOUS task's summary as this session's own history.
    this.compactSummary = null;
    this.compactPin = null;
    this.ledgerPending = null;
    this.wmapDirty = true;
    this.history = [{ role: "system", content: this.buildSystemPrompt() }];
  }

  /** Restore a saved session (without the system prompt) and reconstruct the
   *  session-scoped file ledger + primary objective from the saved messages.
   *  F13: `unverified` = an UNSIGNED legacy transcript — user rows carry a
   *  visible provenance marker and the objective is NOT seeded from it (the
   *  existing "["-prefix filter then keeps every marked row out of the
   *  objective path: a fabricated first message cannot hijack the pinned
   *  PRIMARY USER OBJECTIVE). */
  loadMessages(messages: Array<{ role: "user" | "assistant" | "system" | "tool"; content: string; tool_call_id?: string; toolCalls?: NativeToolCall[]; thinking?: string }>, opts?: { unverified?: boolean }) {
    this.sessionFiles.clear();
    this.primaryObjective = "";
    this.objectiveLedger = new ObjectiveGuardLedger();
    // Same cross-session hygiene as resetHistory: drop the old conversation's
    // compaction ledger and anchor state so a restored session starts clean
    // (asymmetric with resetHistory before the 2026-11-15 fix).
    this.compactSummary = null;
    this.compactPin = null;
    this.ledgerPending = null;
    this.wmapDirty = true;
    this.goalAnchorState = { ...INITIAL_GOAL_STATE };
    // NB: only PLAIN user rows are marked — prefixing <mresult rows would
    // break the restored-timeline parsers; the marker on the surrounding
    // user turn flags the whole transcript's provenance.
    const mark = (content: string, role: string): string =>
      opts?.unverified && role === "user" && !content.startsWith("<mresult") && !content.startsWith("[")
        ? `[restored transcript — unverified provenance]\n${content}`
        : content;
    const nonSys = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ ...m, content: mark(m.content, m.role) }));
    const firstUser = nonSys.find(
      (m) => m.role === "user" && !m.content.startsWith("<mresult") && !m.content.startsWith("["),
    );
    // GOAL ANCHOR V2 RESUME FIX (final audit P1): the objective was seeded
    // from the FIRST user message — under V2 the current task is the LATEST
    // one, so a resumed multi-task session was steered back to task 1 after a
    // crash+resume. Seed from the last qualifying user message under the flag;
    // the legacy anchor keeps its first-message source.
    const objectiveSource = this.goalAnchorV2
      ? [...nonSys].reverse().find(
          (m) => m.role === "user" && !m.content.startsWith("<mresult") && !m.content.startsWith("["),
        )
      : firstUser;
    if (objectiveSource && objectiveSource.content.trim().length > 20) {
      this.primaryObjective = objectiveSource.content.trim().replace(/\s+/g, " ").slice(0, 240);
    }
    for (const m of nonSys) {
      const re = /\b(Created|Overwrote|Edited)\s+([^\s(\n\r]+)\s+\(/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(m.content || "")) !== null) {
        const kind = match[1] === "Created" ? "created" : "edited";
        const p = normPath(match[2]);
        if (p) this.sessionFiles.set(p, this.sessionFiles.get(p) === "created" ? "created" : kind);
      }
    }
    this.history = [
      { role: "system", content: this.buildSystemPrompt() },
      ...nonSys,
    ];
  }

  /** Compact conversation for display / persistence inspection. */
  visibleMessages(): Array<{ role: string; content: string; toolCalls?: NativeToolCall[]; thinking?: string }> {
    return this.history.filter((m) => m.role !== "system").map((m) => ({
      role: m.role, content: m.content,
      ...(m.toolCalls ? { toolCalls: m.toolCalls } : {}),
      ...((m as { thinking?: string }).thinking ? { thinking: (m as { thinking?: string }).thinking } : {}),
    }));
  }


  /** One user turn → agent loop until a plain (tool-free) assistant reply. */
  async run(userText: string, signal?: AbortSignal, images?: string[]): Promise<void> {
    return runTurnLoop(this as unknown as TurnLoopHost, userText, signal, images);
  }

  private async runTeardown(): Promise<void> {
    return runTurnTeardown(this as unknown as ToolDispatchHost);
  }

  private isParallelReadOnly(call: ParsedToolCall): boolean {
    return isParallelReadOnlyCall(this as unknown as ToolDispatchHost, call);
  }

  private async execParallelReadBatch(
    batch: Array<{ call: ParsedToolCall; native?: NativeToolCall }>,
    roundOutputs: string[],
    signal?: AbortSignal,
  ): Promise<void> {
    return execParallelReadBatchImpl(this as unknown as ToolDispatchHost, batch, roundOutputs, signal);
  }

  private async execToolCall(
    call: ParsedToolCall,
    deferred?: DeferredResult[],
    outputsSink?: string[],
    native?: NativeToolCall,
    signal?: AbortSignal,
    uiOverride?: AgentUi,
  ): Promise<void> {
    return execToolCallImpl(this as unknown as ToolDispatchHost, call, deferred, outputsSink, native, signal, uiOverride);
  }

  private async flushPendingSnapshot(): Promise<void> {
    return flushPendingSnapshotImpl(this as unknown as ToolDispatchHost);
  }

  private recentFailureDigest(maxItems = 3): string[] {
    return recentFailureDigestImpl(this.history, maxItems);
  }

  private pushToolResult(name: string, output: string, testMode?: boolean, native?: NativeToolCall): void {
    pushToolResultImpl(this.history, name, output, testMode, native);
  }

  /** Compaction ledger cache (Tier 2): the summary is reused while the
   *  dropped head grows < 40% since it was computed — a long session pays
   *  ONE summarization call every few dozen rounds, not one per round.
   *  ROADMAP 0.5: the summary is built AFTER the turn (buildLedgerNow from
   *  teardown) — the request path NEVER waits for an LLM summarization call
   *  (a live round once stalled its slot behind its own ledger build). */
  private compactSummary: { sigChars: number; text: string } | null = null;
  /** KV-CACHE HYSTERESIS PIN (RCA 2026-11-23): once compaction fires, pin the
   *  compacted prefix + cutAt boundary down to ~65% of effBudget so the next
   *  ~15-25 rounds append ONLY to the tail — keeping the prompt prefix
   *  byte-identical and preserving llama.cpp / vLLM / cloud KV cache hits
   *  (eliminated 50s/round re-prefill thrashing on 23k-token contexts). */
  private compactPin: {
    pinAt: number;
    cutAt: number;
    ledgerText: string | null;
    prefix: ChatMessage[];
    prefixTokens: number;
  } | null = null;
  /** pending ledger input captured by fitToBudget, built at turn end */
  private ledgerPending: { sig: number; transcript: string } | null = null;
  private ledgerBuilding = false;

  /** Two-tier context builder (replaces the old hard-cut fitToBudget):
   *  verbatim newest window + PINNED original task + Tier-1 compressed old
   *  tool results + (only if still over budget) a Tier-2 LLM state ledger.
   *  this.history is NEVER mutated — compaction is request-time only.
   *  ROADMAP 0.4: the budget is TOKENS (script-aware estimates), not chars —
   *  the flat 1.8 chars/token ratio was ~2.4× off for English code. */
  private async fitToBudget(history: ChatMessage[], budget: number): Promise<ChatMessage[]> {
    // reserve room for the cached ledger BEFORE building the window — it rides
    // on top of everything, so its tokens must come out of the budget first
    const ledgerReserve = this.compactSummary ? estimateTokens(this.compactSummary.text) + 44 : 0;
    const effBudget = Math.max(1024, budget - ledgerReserve);
    const system = history.filter((m) => m.role === "system");
    const rest = history.filter((m) => m.role !== "system");
    const sysLen = estimateMessagesTokens(system);

    // PIN the objective: legacy = the FIRST real user message (original task).
    // GOAL ANCHOR V2: pin the LATEST real user message (the CURRENT task) —
    // multi-task sessions stop steering back to task 1 under compaction, and
    // the head carries the COMPLETED TASKS note for context.
    const realUserIdx: number[] = [];
    rest.forEach((m, i) => {
      if (m.role === "user" && !m.content.startsWith("<mresult") && !m.content.startsWith("[")) realUserIdx.push(i);
    });
    const pinAt =
      realUserIdx.length === 0
        ? -1
        : this.goalAnchorV2
          ? realUserIdx[realUserIdx.length - 1]
          : realUserIdx[0];
    const completedNote = this.goalAnchorV2 ? completedTasksNote(this.goalAnchorState.completed) : null;
    const unfinishedNote = this.goalAnchorV2 ? unfinishedTasksNote(this.goalAnchorState.unfinished ?? []) : null;
    let pinned = pinAt >= 0 ? rest[pinAt] : null;
    if (pinned && (completedNote || unfinishedNote))
      pinned = { ...pinned, content: pinned.content + "\n\n" + [completedNote, unfinishedNote].filter(Boolean).join("\n") };
    const pinLen = pinned ? estimateTokens(pinned.content) + 4 : 0;

    // FAST-PATH KV-CACHE REUSE: if a previous compaction pinned a prefix that
    // still fits with the newly appended tail messages, reuse it VERBATIM so
    // cutAt never shifts round-to-round and the backend keeps 95-100% KV cache.
    // NOTE (RCA 2026-11-23): do NOT compare exact `budget === pin.budget` —
    // tokCorrection EMA drifts `budget` by ±1-15 tokens every round, which used
    // to throw away compactPin on almost every single turn. The real invariant
    // is simply `sysLen + prefixTokens + tailTokens <= effBudget` below.
    const curLedgerText = this.compactSummary?.text ?? null;
    if (
      this.compactPin &&
      this.compactPin.pinAt === pinAt &&
      this.compactPin.ledgerText === curLedgerText &&
      this.compactPin.cutAt <= rest.length
    ) {
      const tail: ChatMessage[] = [];
      for (let i = this.compactPin.cutAt; i < rest.length; i++) {
        if (i !== pinAt) tail.push(rest[i]);
      }
      if (tail.length >= 2 && sysLen + this.compactPin.prefixTokens + estimateMessagesTokens(tail) <= effBudget) {
        return [...system, ...this.compactPin.prefix, ...tail];
      }
      this.compactPin = null;
    }

    // verbatim window: newest-first, keep while it fits. ATOMIC GROUPS
    // (live 31/10): an assistant carrying tool_calls and its role:"tool"
    // results are ONE unit — severing the pair crashes llama.cpp's harmony
    // template (Jinja CallExpression 500 → 8 retries → fatal on a fat session).
    const groups: Array<{ start: number; end: number; tokens: number }> = [];
    for (let i = 0; i < rest.length; ) {
      const m = rest[i];
      if (m.role === "assistant" && m.toolCalls?.length) {
        let j = i + 1;
        while (j < rest.length && rest[j].role === "tool") j++;
        groups.push({ start: i, end: j, tokens: estimateMessagesTokens(rest.slice(i, j)) });
        i = j;
      } else {
        groups.push({ start: i, end: i + 1, tokens: estimateTokens(m.content) + 4 });
        i++;
      }
    }
    // Check first whether the ENTIRE conversation fits without compaction.
    const totalNonPinned = groups.reduce((s, g) => s + (g.start === pinAt ? 0 : g.tokens), 0);
    if (sysLen + pinLen + totalNonPinned <= effBudget) {
      const head: ChatMessage[] = pinned ? [pinned] : [];
      const kept = rest.filter((_, i) => i !== pinAt);
      return [...system, ...head, ...kept];
    }

    // Over budget → compact with HYSTERESIS: target ~65% of effBudget so the
    // pinned compacted prefix has ~35% headroom for future rounds without
    // re-shifting cutAt on every single turn (KV cache preservation).
    const hysteresisTarget = Math.max(sysLen + pinLen + 1200, Math.floor(effBudget * 0.65));
    const windowCeiling = Math.min(effBudget, hysteresisTarget);

    const keptIdx: number[] = [];
    let cutAt = 0;
    let keptLen = 0;
    for (let gi = groups.length - 1; gi >= 0; gi--) {
      const g = groups[gi];
      if (g.start === pinAt) { cutAt = g.start; continue; } // pinned → served as head
      // STRICT budget floor (radical 30/10 15:0x): only 2 newest MESSAGES are
      // guaranteed verbatim, everything else must fit.
      if (sysLen + pinLen + keptLen + g.tokens > windowCeiling && keptIdx.length >= 2) { cutAt = g.start; break; }
      for (let k = g.end - 1; k >= g.start; k--) keptIdx.unshift(k);
      keptLen += g.tokens;
      cutAt = g.start;
    }
    const kept = keptIdx.map((i) => rest[i]);
    const dropped = rest.slice(0, cutAt).filter((_, i) => i !== pinAt);
    const head: ChatMessage[] = pinned ? [pinned] : [];
    if (!dropped.length) return [...system, ...head, ...kept];

    // TIER 1: deterministic compression of the dropped block's fat results.
    // Tool results live as role:"tool" (native wire) OR role:"user" wrapped in
    // <mresult> (text protocol) — both are the fat of an old transcript.
    const isToolResult = (m: ChatMessage) =>
      m.role === "tool" || (m.role === "user" && m.content.startsWith("<mresult"));
    const tier1 = dropped.map((m) => (isToolResult(m) ? { ...m, content: compressToolMsg(m.content) } : m));
    const tier1Len = estimateMessagesTokens(tier1);
    const pinCutAt = keptIdx.length ? keptIdx[0] : rest.length;
    const pinAndReturn = (prefix: ChatMessage[]): ChatMessage[] => {
      const prefixTokens = estimateMessagesTokens(prefix);
      // Only pin when the compacted result leaves real headroom (< 92% of effBudget)
      if (sysLen + prefixTokens + keptLen <= Math.floor(effBudget * 0.92)) {
        this.compactPin = { pinAt, cutAt: pinCutAt, ledgerText: curLedgerText, prefix, prefixTokens };
      }
      return [...system, ...prefix, ...kept];
    };
    if (sysLen + pinLen + tier1Len + keptLen <= windowCeiling) {
      return pinAndReturn([...head, ...tier1]);
    }

    // TIER 2 (ROADMAP 0.5): the state ledger is built AFTER the turn —
    // this round gets the deterministic best-fit and the builder runs at
    // teardown (the generation slot is free then; zero competition).
    const sigChars = dropped.reduce((s, m) => s + m.content.length, 0);
    const cacheFresh = this.compactSummary && sigChars <= this.compactSummary.sigChars * 1.4;
    if (!cacheFresh) this.ledgerPending = { sig: sigChars, transcript: droppedTranscript(dropped) };
    // remaining room after the verbatim window — the newest dropped messages
    // stay available in compressed form up to that much (30% cap inside windowCeiling)
    const remain = Math.max(0, windowCeiling - (sysLen + pinLen + keptLen));
    const tailBudget = Math.max(0, Math.min(Math.max(400, Math.floor(windowCeiling * 0.25)), remain));
    const tier1Tail: ChatMessage[] = [];
    let tailLen = 0;
    for (let i = tier1.length - 1; i >= 0; i--) {
      const l = estimateTokens(tier1[i].content) + 4;
      if (tailLen + l > tailBudget) break;
      tier1Tail.unshift(tier1[i]);
      tailLen += l;
    }
    const contractBlock = this.sessionFiles.size > 0 ? buildSessionContractMap(this.sessionFiles, getCwd()) : "";
    if (this.compactSummary) {
      const ledgerBody =
        "<session_checkpoint>\n" +
        "[compacted context ledger — the earlier part of this conversation was compacted into this summary]\n" +
        this.compactSummary.text +
        (contractBlock && !this.compactSummary.text.includes("WORKSPACE API CONTRACTS")
          ? "\n\n" + contractBlock
          : "") +
        "\n</session_checkpoint>";
      const ledger: ChatMessage = { role: "user", content: ledgerBody };
      return pinAndReturn([...head, ledger, ...tier1Tail]);
    }
    // no ledger YET (first overflow, builder queued for teardown) — build a
    // fast deterministic checkpoint of dropped follow-up user requests,
    // touched session files, and live workspace API contracts if budget permits.
    const followUps = dropped
      .filter((m) => m.role === "user" && !m.content.startsWith("<mresult") && !m.content.startsWith("["))
      .map((m) => "- " + m.content.trim().replace(/\s+/g, " ").slice(0, 200))
      .slice(-5);
    const touchedSummary = [...this.sessionFiles.entries()]
      .slice(0, 12)
      .map(([f, st]) => `${f} (${st})`)
      .join(", ");
    if (followUps.length > 0 || touchedSummary || contractBlock) {
      const miniText =
        "<session_checkpoint>\n[deterministic context summary — earlier turns]\n" +
        (followUps.length ? `Follow-up user instructions:\n${followUps.join("\n")}\n` : "") +
        (touchedSummary ? `Session files: ${touchedSummary}\n` : "") +
        (contractBlock ? `${contractBlock}\n` : "") +
        "</session_checkpoint>";
      const miniTokens = estimateTokens(miniText) + 4;
      if (sysLen + pinLen + tailLen + keptLen + miniTokens <= effBudget) {
        return pinAndReturn([...head, { role: "user", content: miniText.trim() }, ...tier1Tail]);
      }
      // If contractBlock pushed over budget, retry without contractBlock
      const compactMini =
        "<session_checkpoint>\n[deterministic context summary — earlier turns]\n" +
        (followUps.length ? `Follow-up user instructions:\n${followUps.join("\n")}\n` : "") +
        (touchedSummary ? `Session files: ${touchedSummary}\n` : "") +
        "</session_checkpoint>";
      if (sysLen + pinLen + tailLen + keptLen + estimateTokens(compactMini) + 4 <= effBudget) {
        return pinAndReturn([...head, { role: "user", content: compactMini.trim() }, ...tier1Tail]);
      }
    }
    return pinAndReturn([...head, ...tier1Tail]);
  }

  /** Never let a compaction slice sever an assistant↔tool pair: the harmony
   *  template 500s on orphan tool_calls (live 31/10: Jinja CallExpression
   *  crash → 8 retries → fatal). Orphan tool results are dropped; assistants
   *  whose results were cut keep their text with the calls stripped. */
  /** ROADMAP 0.5: build the pending state ledger (called fire-and-forget from
   *  teardown — the turn is over, the slot is free, nothing competes). A
   *  failed build is silent: the deterministic tiers keep working forever. */
  private async buildLedgerNow(): Promise<void> {
    const pend = this.ledgerPending;
    if (!pend || this.ledgerBuilding) return;
    this.ledgerPending = null;
    this.ledgerBuilding = true;
    try {
      const choice = await this.provider.chatAuto(
        [
          // GOAL ANCHOR V2: the ledger's OBJECTIVE keys on the CURRENT task
          // (latest user message) + a COMPLETED TASKS line — the old prompt
          // steered every compaction back to the FIRST task of the session.
          { role: "system", content: compactSystemPrompt(COMPACT_SYSTEM, this.goalAnchorV2, this.goalAnchorState.completed) },
          { role: "user", content: "Transcript to compact:\n\n" + pend.transcript },
        ],
        () => {},
      );
      const text = (choice?.content ?? "").trim();
      // Checkpoint self-validation: reject empty, degenerate special-token, or
      // stub (<40 char) compaction outputs so a malformed LLM response never
      // corrupts or replaces the deterministic context checkpoint.
      if (text.length >= 40 && !DEGENERATE_FINAL_RE.test(text)) {
        this.compactSummary = { sigChars: pend.sig, text };
        this.compactPin = null; // next round incorporates the freshly built ledger
      }
    } catch { /* offline/abort — deterministic path keeps working */ }
    finally {
      this.ledgerBuilding = false;
    }
  }
}
