/* ROADMAP 2.3 — read-only research subagent.
 * A bounded mini-loop with its OWN context budget: the main model delegates a
 * exploration question, this loop investigates with the real read-only tools
 * (read/list/glob/grep/walk — full jail + numbered-read semantics inherited),
 * and the final answer returns to the main agent as a compact summary.
 *
 * Zero agent.ts imports (no cycle): provider + tools + toolparse only. The
 * provider sits on a swappable instance field so tests can script it without
 * a real model (same pattern as loop.test.cjs). */
"use strict";

import { type ChatMessage } from "../providers/openai";
import { createProvider, type LLMProvider } from "../providers/factory";
import { TOOLS } from "../tools";
import { extractToolCalls, extractQwenDrift } from "./toolparse";
import { resolveExplorer, resolvePlanner, resolveReviewer, buildRoleConfig } from "./roles";
import { DEGENERATE_FINAL_RE } from "./evidence";
import { createWorktree, diffWorktree } from "../worktree";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Config } from "../config";
import type { ToolContext } from "../types";

const MAX_ROUNDS = 8;
const SUMMARY_CAP = 2400;      // main loop caps tool output at 4000 — stay well under
const TOOL_RESULT_CAP = 4000;  // mirror agent.ts pushToolResult cap
const READ_ONLY = ["read", "list", "glob", "grep", "walk", "ast_read", "find_symbol", "find_references", "diagnostics"] as const;

export interface SubagentResult {
  summary: string;
  rounds: number;
  aborted: boolean;
}

export interface SubagentOpts {
  cfg: Config;
  task: string;
  cwd: string;
  signal?: AbortSignal;
  /** progress lines → main loop's ui.toolStatus (and thus telemetry 2.2) */
  onStatus?: (msg: string) => void;
  maxRounds?: number;
}

const SUB_TOOLS = TOOLS.filter((t) => (READ_ONLY as readonly string[]).includes(t.spec.name));
const SUB_TOOL_NAMES = SUB_TOOLS.map((t) => t.spec.name).join(", ");
const SUB_TOOL_SET = new Set(SUB_TOOLS.map((t) => t.spec.name));

/** Extract tool calls from a subagent model turn, salvaging Qwen XML `<tool_call>`
 *  or legacy `<mtool>` drift when a native-mode model leaks tool syntax into
 *  plain content instead of structured `tool_calls` (RCA 2026-11-29). */
function parseSubagentCalls(
  choice: { content?: string; toolCalls?: Array<{ name: string; args: Record<string, unknown>; id?: string }> } | undefined,
  native: boolean,
  allowedNames: Set<string>,
): { content: string; calls: Array<{ name: string; args: Record<string, unknown>; id?: string }> } {
  const rawContent = (choice?.content ?? "").trim();
  if (native) {
    const direct = (choice?.toolCalls ?? []).map((c) => ({ name: c.name, args: c.args, id: c.id }));
    if (direct.length) return { content: rawContent, calls: direct };
    if (rawContent) {
      const drift = extractQwenDrift(rawContent, allowedNames);
      if (drift.calls.length) {
        let clean = rawContent;
        for (const sp of drift.spans) clean = clean.replace(sp, "");
        clean = clean.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "").trim();
        return { content: clean, calls: drift.calls.map((c) => ({ name: c.name, args: c.args })) };
      }
      const mtools = extractToolCalls(rawContent).filter((c) => allowedNames.has(c.name));
      if (mtools.length) {
        const clean = rawContent.replace(/<mtool>[\s\S]*?<\/mtool>/gi, "").trim();
        return { content: clean, calls: mtools.map((c) => ({ name: c.name, args: c.args })) };
      }
    }
    return { content: rawContent, calls: [] };
  }
  const mtools = extractToolCalls(rawContent);
  if (mtools.length) return { content: rawContent, calls: mtools };
  if (rawContent) {
    const drift = extractQwenDrift(rawContent, allowedNames);
    if (drift.calls.length) {
      let clean = rawContent;
      for (const sp of drift.spans) clean = clean.replace(sp, "");
      clean = clean.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "").trim();
      return { content: clean, calls: drift.calls.map((c) => ({ name: c.name, args: c.args })) };
    }
  }
  return { content: rawContent, calls: [] };
}

const argType = (k: string) => (/depth|offset|limit|timeout/i.test(k) ? "integer" : "string");

const SUB_SCHEMAS = SUB_TOOLS.map((t) => ({
  type: "function",
  function: {
    name: t.spec.name,
    description: t.spec.description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(t.spec.parameters).map(([k, desc]) => [k, { type: argType(k), description: desc }]),
      ),
      required: Object.entries(t.spec.parameters)
        .filter(([, desc]) => !/\boptional\b/i.test(desc))
        .map(([k]) => k),
    },
  },
}));

const SYSTEM_PROMPT =
  `You are a READ-ONLY research subagent inside a coding agent. Your job: answer ONE research ` +
  `question about the codebase using only these tools: ${SUB_TOOL_NAMES}. ` +
  `You cannot write, edit, or run anything. Investigate efficiently (a few targeted lookups, not ` +
  `exhaustive sweeps), then END with your final answer: a compact factual summary — paths, names, ` +
  `line references, concrete findings. No preamble, no restating the question. If the answer is not ` +
  `findable, say exactly what you checked and what is missing.`;

export function createSubagent(opts: SubagentOpts): { run(): Promise<SubagentResult>; provider: LLMProvider } {
  const maxRounds = opts.maxRounds ?? MAX_ROUNDS;
  // Phase 3: the explorer role rides its own endpoint when roles.explorer is
  // configured — otherwise the main config, byte-identical to the old path.
  // The wire-protocol law applies to the RESOLVED model: the explorer's own
  // family decides native/text mode (a qwen explorer on a gpt-oss main loop
  // must run text, and vice versa).
  const ep = resolveExplorer(opts.cfg);
  const subCfg: Config = { ...opts.cfg, baseURL: ep.baseURL, apiKey: ep.apiKey, model: ep.model };
  // Unified wire protocol: native tool_calls by default for all models;
  // explicit `nativeTools: false` selects legacy <mtool> text mode.
  const native = subCfg.nativeTools !== false;
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: opts.task },
  ];

  const execCall = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const tool = SUB_TOOLS.find((t) => t.spec.name === name);
    if (!tool) {
      return `ERROR: the subagent is read-only — "${name}" is not available. Use only: ${SUB_TOOL_NAMES}.`;
    }
    const ctx: ToolContext = { cwd: opts.cwd, approve: async () => true, signal: opts.signal };
    try {
      const r = await tool.run(args, ctx);
      return (r.output || "(empty result)").slice(0, TOOL_RESULT_CAP);
    } catch (err) {
      return `ERROR: ${err instanceof Error ? err.message : String(err)}`.slice(0, TOOL_RESULT_CAP);
    }
  };

  const api = {
    // Swappable for tests (loop.test.cjs pattern): run() reads THIS property
    // each round, so `sub.provider = mock` takes effect immediately.
    // Phase 3: built on the explorer-resolved config (main config when the
    // role is absent — identical object semantics to the old constructor call).
    provider: createProvider(subCfg) as LLMProvider,
    async run(): Promise<SubagentResult> {
      let rounds = 0;
      let lastContent = "";
      for (; rounds < maxRounds; rounds++) {
        if (opts.signal?.aborted) {
          return { summary: (lastContent || "no findings yet").slice(0, SUMMARY_CAP) + "\n[subagent aborted]", rounds, aborted: true };
        }
        opts.onStatus?.(`subagent round ${rounds + 1}/${maxRounds}`);
        let content = "";
        let calls: Array<{ name: string; args: Record<string, unknown>; id?: string }> = [];
        if (native) {
          const choice = await api.provider.chatTools(messages, SUB_SCHEMAS, opts.signal);
          ({ content, calls } = parseSubagentCalls(choice, true, SUB_TOOL_SET));
        } else {
          const choice = await api.provider.chatAuto(messages, () => { }, opts.signal);
          ({ content, calls } = parseSubagentCalls(choice, false, SUB_TOOL_SET));
        }
        lastContent = content;
        if (!calls.length) {
          // no tool calls → this round's content IS the final summary
          const summary = (content || "no findings").slice(0, SUMMARY_CAP);
          return { summary, rounds: rounds + 1, aborted: false };
        }
        // execute + feed results back (protocol-faithful, same shapes as agent.ts)
        if (native) {
          messages.push({ role: "assistant", content, toolCalls: calls.map((c) => ({ id: c.id ?? `s${rounds}-${c.name}`, name: c.name, args: c.args })) });
          for (const c of calls) {
            const out = await execCall(c.name, c.args);
            messages.push({ role: "tool", content: out, tool_call_id: c.id ?? `s${rounds}-${c.name}` });
          }
        } else {
          const results = [];
          for (const c of calls) {
            const out = await execCall(c.name, c.args);
            results.push(`<mresult tool="${c.name}">\n${out}\n</mresult>`);
          }
          messages.push({ role: "assistant", content });
          messages.push({ role: "user", content: results.join("\n\n") });
        }
      }
      return {
        summary: (lastContent || "no findings").slice(0, SUMMARY_CAP) + "\n[subagent budget exhausted — partial findings]",
        rounds,
        aborted: false,
      };
    },
  };

  return api;
}

/* ── SEQUENTIAL SPECIALIST: ISOLATED REVIEWER SUBAGENT ────────────────────
 * Runs in a fresh, unbiased context (default 6 rounds) to inspect the current
 * git diff, read touched files, run the project's test runner, and report any
 * bugs, regressions, or missing edge cases. Strictly read-only + test execution. */
const REVIEW_TOOLS_LIST = [
  "read",
  "list",
  "glob",
  "grep",
  "walk",
  "ast_read",
  "find_symbol",
  "find_references",
  "diagnostics",
  "run_tests",
  "snap_diff",
] as const;

function buildSchemas(tools: typeof TOOLS) {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.spec.name,
      description: t.spec.description,
      parameters: {
        type: "object",
        properties: Object.fromEntries(
          Object.entries(t.spec.parameters).map(([k, desc]) => [k, { type: argType(k), description: desc }]),
        ),
        required: Object.entries(t.spec.parameters)
          .filter(([, desc]) => !/\boptional\b/i.test(desc))
          .map(([k]) => k),
      },
    },
  }));
}

function captureGitDiffSnapshot(cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile("git", ["diff", "HEAD"], { cwd, timeout: 10_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) { resolve(""); return; }
      resolve(String(stdout).slice(0, 6000));
    });
  });
}

export interface ReviewerOpts {
  cfg: Config;
  focus: string;
  cwd: string;
  changedFiles?: string[];
  /** Compact diff hunks captured from this turn's write/edit calls — gives the
   *  Reviewer line-level visibility even in non-git workspaces (RCA 2026-11-29). */
  recentDiffs?: string[];
  signal?: AbortSignal;
  onStatus?: (msg: string) => void;
  approve?: (toolName: string, args: Record<string, unknown>) => Promise<boolean>;
  maxRounds?: number;
  /** Wall-clock budget in milliseconds (default: 90_000; 0 disables timeout). */
  timeoutMs?: number;
}

/** Detect leaked unexecuted tool-call XML/markup or empty content in a
 *  Reviewer subagent response (Session 2 RCA 2026-11-30: Qwen emitted raw
 *  `<tool_call><function=read>...` on the tool-less synthesis round and the
 *  agent falsely treated it as PASS). */
export function isCorruptReviewerOutput(text: string): boolean {
  const s = String(text ?? "").trim();
  if (!s) return true;
  if (/<tool_call\b|<\/tool_call>|<function=[a-z_]|<parameter=[a-z_]|<mtool\b/i.test(s)) {
    const stripped = s
      .replace(/<tool_call[\s\S]*?(?:<\/tool_call>|$)/gi, "")
      .replace(/<mtool[\s\S]*?(?:<\/mtool>|$)/gi, "")
      .replace(/<function=[\s\S]*?(?:<\/function>|$)/gi, "")
      .trim();
    // Corrupt if the leaked markup had no genuine verdict alongside it
    if (!/\b(?:PASS|ISSUES?\s+FOUND)\b/i.test(stripped)) return true;
  }
  return false;
}

/** Package 14 Phase B: true ONLY when Reviewer output contains an explicit
 *  `PASS` or `ISSUES FOUND` verdict outside any leaked tool-call XML.
 *  Prevents narration stubs ("Now let me read the remaining sections...")
 *  from leaking as valid review summaries or being silently treated as PASS. */
export function hasExplicitReviewerVerdict(text: string): boolean {
  const s = String(text ?? "").trim();
  if (!s || isCorruptReviewerOutput(s)) return false;
  const stripped = s
    .replace(/<tool_call[\s\S]*?(?:<\/tool_call>|$)/gi, "")
    .replace(/<mtool[\s\S]*?(?:<\/mtool>|$)/gi, "")
    .replace(/<function=[\s\S]*?(?:<\/function>|$)/gi, "")
    .trim();
  if (!stripped) return false;
  // Package 17 Phase B: reject unresolved thinking-out-loud drafts ("Let me
  // re-check...", "Actually, let me...") even if they mention PASS / ISSUES FOUND.
  if (
    /\b(?:let\s+me\s+(?:re-?check|check|verify|inspect|look\s+at|double-?check)|wait,?\s+let\s+me|actually,?\s+(?:let\s+me|i\s+(?:need|should)\s+(?:to\s+)?(?:check|verify|inspect)))\b/i.test(
      stripped,
    )
  ) {
    return false;
  }
  return /\b(?:PASS|ISSUES?\s+FOUND)\b/i.test(stripped);
}

/** Deterministic mechanical fallback when the Reviewer LLM fails to produce
 *  an explicit PASS/ISSUES FOUND verdict. Strictly Fail-Closed: ALWAYS emits
 *  `REVIEW INCOMPLETE` with real disk facts and NEVER claims `PASS`. */
function buildMechanicalFallbackReport(cwd: string, changedFiles: string[]): string {
  const checked = changedFiles.slice(0, 25);
  const facts: string[] = [];
  for (const rel of checked) {
    const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel);
    try {
      if (!fs.existsSync(abs)) {
        facts.push(`${rel} (missing on disk)`);
        continue;
      }
      const stat = fs.statSync(abs);
      if (!stat.isFile()) {
        facts.push(`${rel} (not a regular file)`);
        continue;
      }
      const raw = fs.readFileSync(abs, "utf8");
      const lines = raw.length === 0 ? 0 : raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
      facts.push(`${rel} (present, ${lines} lines)`);
    } catch {
      facts.push(`${rel} (unreadable)`);
    }
  }
  const detail = facts.length
    ? `Changed files mechanical check (${checked.length}): ${facts.join("; ")}.`
    : "No changed file list provided for mechanical check.";
  return (
    "REVIEW INCOMPLETE (mechanical fallback — no LLM verdict produced; do NOT treat as PASS): " +
    `${detail} Automated review could not finish; manual or re-run verification required.`
  ).slice(0, SUMMARY_CAP);
}

export function createReviewerSubagent(opts: ReviewerOpts): { run(): Promise<SubagentResult>; provider: LLMProvider } {
  const maxRounds = opts.maxRounds ?? 5;
  const timeoutMs = opts.timeoutMs === undefined ? 90_000 : opts.timeoutMs;
  const revTools = TOOLS.filter((t) => (REVIEW_TOOLS_LIST as readonly string[]).includes(t.spec.name));
  const revNames = revTools.map((t) => t.spec.name).join(", ");
  const revToolSet = new Set(revTools.map((t) => t.spec.name));
  const revSchemas = buildSchemas(revTools);
  const revCfg = buildRoleConfig(opts.cfg, resolveReviewer(opts.cfg));
  const native = revCfg.nativeTools !== false;

  const isLargeTestRepo = (): boolean => {
    try {
      if (fs.existsSync(path.join(opts.cwd, "tests", "runtests.py"))) return true;
      const tdir = path.join(opts.cwd, "tests");
      return fs.existsSync(tdir) && fs.statSync(tdir).isDirectory() && fs.readdirSync(tdir).length > 25;
    } catch {
      return false;
    }
  };

  const systemPrompt =
    `You are an impartial, READ-ONLY Code Reviewer & Verifier subagent running in a fresh context. ` +
    `Your job: inspect the exact changed diff lines and touched files, verify cross-file contracts ` +
    `(HTML IDs/classes/data-* attributes vs JS selectors/handlers, CSS theme/state rules vs JS toggles, and module imports/exports/signatures), ` +
    `verify edge cases/regressions ` +
    `(including broken UI markup/styles/scripts, invalid tags, wrong API arguments, or dead handlers), ` +
    `and run targeted tests with run_tests when appropriate (run ONLY targeted tests for the changed module — never full: true on large repositories). Also verify that the test suite actually exercises ` +
    `the real application entry point / UI constructor AND interactive callbacks/rendering (not only isolated helper ` +
    `functions, bare imports, or shallow hasattr/callable/assertIsNotNone checks) — if a GUI window, CLI entrypoint, ` +
    `or main app class is never instantiated/invoked in tests, OR if GUI/DOM tests only assert hasattr/callable/isNotNone ` +
    `without invoking real handlers, rendering, or state transitions (so broken widget APIs like CTkImage on Canvas, ` +
    `missing colorchooser imports, or invalid dialog options go undetected), flag ISSUES FOUND so constructor, widget, ` +
    `and runtime wiring bugs are caught by real execution rather than assumed by reading. ` +
    `Available tools: ${revNames}. You CANNOT modify files. End with a crisp verdict: PASS (no issues) or ISSUES FOUND with exact file:line findings. ` +
    `Do NOT write PASS: or ISSUES FOUND: until you have finalized your decision. Do NOT include phrases like 'Let me re-check...' or 'Actually...' in the same response as your verdict.`;

  const execCall = async (name: string, args: Record<string, unknown>, sig?: AbortSignal): Promise<string> => {
    const tool = revTools.find((t) => t.spec.name === name);
    if (!tool) {
      return `ERROR: reviewer subagent is read-only — "${name}" is not available. Use only: ${revNames}.`;
    }
    // Wave 2 (P1-1): prevent Reviewer from triggering full monorepo test suites
    if (name === "run_tests" && isLargeTestRepo()) {
      const hasPath = typeof args.path === "string" && args.path.trim().length > 0;
      const wantFull = args.full === true || (typeof args.full === "string" && args.full.trim().toLowerCase() === "true");
      if (!hasPath) {
        return "ERROR: Reviewer runs targeted tests only on large repositories — pass a specific test file or module directory in `path` (do not run the full monorepo test suite inside review).";
      }
      if (wantFull) {
        args = { ...args, full: false };
      }
    }
    // Package 14 Phase B: Reviewer reads changed files without wasting rounds
    // bouncing off the 250-line ast_read refusal when no explicit slice was passed.
    const effectiveArgs =
      name === "read" &&
      args.offset === undefined &&
      args.limit === undefined &&
      args.allow_full === undefined
        ? { ...args, allow_full: true }
        : args;
    const ctx: ToolContext = {
      cwd: opts.cwd,
      approve: opts.approve ?? (async () => true),
      signal: sig ?? opts.signal,
    };
    try {
      const r = await tool.run(effectiveArgs, ctx);
      return (r.output || "(empty result)").slice(0, TOOL_RESULT_CAP);
    } catch (err) {
      return `ERROR: ${err instanceof Error ? err.message : String(err)}`.slice(0, TOOL_RESULT_CAP);
    }
  };

  const api = {
    provider: createProvider(revCfg) as LLMProvider,
    async run(): Promise<SubagentResult> {
      const changed = (opts.changedFiles ?? []).map((f) => f.trim()).filter(Boolean);
      const reviewCtrl = new AbortController();
      let timedOut = false;
      const onParentAbort = () => reviewCtrl.abort();
      if (opts.signal?.aborted) {
        reviewCtrl.abort();
      } else {
        opts.signal?.addEventListener("abort", onParentAbort, { once: true });
      }
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              reviewCtrl.abort();
            }, timeoutMs)
          : null;
      const reviewSignal = reviewCtrl.signal;
      const timeoutFallback = (roundsDone: number): SubagentResult => ({
        summary: buildMechanicalFallbackReport(opts.cwd, changed).replace(
          "no LLM verdict produced",
          `reviewer timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s`,
        ),
        rounds: roundsDone,
        aborted: false,
      });

      let rounds = 0;
      let lastContent = "";
      try {
      const diffSnap = await captureGitDiffSnapshot(opts.cwd);
      const filesBlock = changed.length
        ? `\n\nFiles created/modified this turn (${changed.length}):\n` +
          changed.slice(0, 25).map((f) => `- ${f}`).join("\n") +
          (changed.length > 25 ? `\n- ... (+${changed.length - 25} more)` : "")
        : "";
      const recentDiffText = (opts.recentDiffs ?? []).filter(Boolean).join("\n\n").slice(0, 5000);
      const diffBlock = diffSnap
        ? `\n\nCurrent git diff (HEAD):\n\`\`\`diff\n${diffSnap}\n\`\`\``
        : recentDiffText
          ? `\n\nRecent edit diffs from this turn (inspect these exact changed lines first!):\n\`\`\`diff\n${recentDiffText}\n\`\`\``
          : changed.length
            ? "\n\n(No git diff available in this workspace — inspect the key created/modified files above directly with read/ast_read and verify with run_tests.)"
            : "";
      const userTask = `Review focus:\n${opts.focus}${filesBlock}${diffBlock}`;
      const messages: ChatMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userTask },
      ];
      let consecutiveNonVerdict = 0;
      let lengthCutOccurred = false;
      for (; rounds < maxRounds; rounds++) {
        if (opts.signal?.aborted) {
          return { summary: (lastContent || "review aborted").slice(0, SUMMARY_CAP) + "\n[reviewer aborted]", rounds, aborted: true };
        }
        if (timedOut || reviewSignal.aborted) {
          return timeoutFallback(rounds);
        }
        opts.onStatus?.(`reviewer round ${rounds + 1}/${maxRounds}`);
        let content = "";
        let finishReason: string | null | undefined;
        let calls: Array<{ name: string; args: Record<string, unknown>; id?: string }> = [];
        try {
          if (native) {
            const choice = await api.provider.chatTools(messages, revSchemas, reviewSignal);
            finishReason = choice?.finishReason;
            ({ content, calls } = parseSubagentCalls(choice, true, revToolSet));
          } else {
            const choice = await api.provider.chatAuto(messages, () => { }, reviewSignal);
            finishReason = choice?.finishReason;
            ({ content, calls } = parseSubagentCalls(choice, false, revToolSet));
          }
        } catch (err) {
          if (timedOut && !opts.signal?.aborted) return timeoutFallback(rounds);
          if (opts.signal?.aborted) {
            return { summary: (lastContent || "review aborted").slice(0, SUMMARY_CAP) + "\n[reviewer aborted]", rounds, aborted: true };
          }
          throw err;
        }
        if (timedOut && !opts.signal?.aborted) return timeoutFallback(rounds + 1);
        lastContent = content;
        if (!calls.length) {
          if (isCorruptReviewerOutput(content) || !hasExplicitReviewerVerdict(content)) {
            consecutiveNonVerdict++;
            // Package 18 Phase A: dedicated recovery for generation-cap cuts inside
            // `<think>` (`finishReason === "length"`): suppress thinking and retry
            // once per streak (reset whenever real tool inspection succeeds), or
            // hand off to tool-less final synthesis if cut on the final loop round.
            // If an immediate retry with thinking ALREADY suppressed still fails
            // (`consecutiveNonVerdict > 1`), fail closed to REVIEW INCOMPLETE.
            if (finishReason === "length" && !reviewSignal.aborted) {
              lengthCutOccurred = true;
              if (consecutiveNonVerdict <= 1) {
                if (rounds < maxRounds - 1) {
                  api.provider.suppressThinkingForNextRequest?.();
                  messages.push({
                    role: "user",
                    content:
                      "Your previous response hit the output length limit while thinking. " +
                      "Reply concisely in PLAIN TEXT ONLY (no XML/tool tags) starting with `PASS:` (no issues) or `ISSUES FOUND:` with exact file:line findings.",
                  });
                  continue;
                }
                // Final loop round cut by length → hand off to tool-less synthesis
                // (which arms thinking suppression itself).
                break;
              }
              return {
                summary: buildMechanicalFallbackReport(opts.cwd, changed),
                rounds: rounds + 1,
                aborted: false,
              };
            }
            // FAIL-CLOSED REVIEWER (RCA 2026-11-30 + Package 14B): never fabricate
            // "PASS" or accept raw `<tool_call>` XML or a narration stub without an
            // explicit PASS / ISSUES FOUND verdict. Retry once with thinking
            // suppressed; if still no verdict, return deterministic mechanical fallback.
            if (consecutiveNonVerdict <= 1 && !reviewSignal.aborted) {
              api.provider.suppressThinkingForNextRequest?.();
              messages.push({
                role: "user",
                content:
                  "Your previous response lacked an explicit review verdict (or was empty / contained unexecuted tool markup). " +
                  "Reply in PLAIN TEXT ONLY (no XML/tool tags) starting with `PASS:` (no issues) or `ISSUES FOUND:` with exact file:line findings.",
              });
              continue;
            }
            return {
              summary: buildMechanicalFallbackReport(opts.cwd, changed),
              rounds: rounds + 1,
              aborted: false,
            };
          }
          return { summary: content.slice(0, SUMMARY_CAP), rounds: rounds + 1, aborted: false };
        }
        // Successful tool calls reset the consecutive non-verdict failure streak
        consecutiveNonVerdict = 0;
        // Package 14 Phase B (Budget Pacing): warn at round `maxRounds - 2` (2 left)
        // and `maxRounds - 1` (1 left / final tool round) so Reviewer synthesizes in time.
        const remaining = maxRounds - (rounds + 1);
        // Package 18 Phase A + Package 19 Phase A: suppress thinking before the
        // final two loop rounds (remaining === 2 and remaining === 1) so the
        // Reviewer delivers its verdict instead of burning 140s+ inside `<think>`.
        if (remaining >= 1 && remaining <= 2) {
          api.provider.suppressThinkingForNextRequest?.();
        }
        const pacingNote =
          remaining === 2
            ? "\n\n[BUDGET WARNING: 2 tool rounds left — finish reading now and deliver your final PASS or ISSUES FOUND verdict.]"
            : remaining === 1
              ? "\n\n[FINAL TOOL ROUND: 1 round left — output plain-text PASS or ISSUES FOUND verdict next (no more tools).]"
              : "";
        if (native) {
          messages.push({ role: "assistant", content, toolCalls: calls.map((c) => ({ id: c.id ?? `r${rounds}-${c.name}`, name: c.name, args: c.args })) });
          for (let ci = 0; ci < calls.length; ci++) {
            const c = calls[ci];
            const out = await execCall(c.name, c.args, reviewSignal);
            const suffix = ci === calls.length - 1 ? pacingNote : "";
            messages.push({ role: "tool", content: out + suffix, tool_call_id: c.id ?? `r${rounds}-${c.name}` });
          }
        } else {
          const results = [];
          for (const c of calls) {
            const out = await execCall(c.name, c.args, reviewSignal);
            results.push(`<mresult tool="${c.name}">\n${out}\n</mresult>`);
          }
          messages.push({ role: "assistant", content });
          messages.push({ role: "user", content: results.join("\n\n") + pacingNote });
        }
      }
      // Final synthesis round: if the Reviewer spent all tool rounds reading
      // files without emitting a final verdict, ask ONCE with zero tools so
      // the main agent receives a concrete PASS / ISSUES FOUND report instead
      // of an empty stub or leaked `<tool_call>` XML (Session 2 RCA 2026-11-30).
      if (!reviewSignal.aborted) {
        for (let synthAttempt = 0; synthAttempt < 2; synthAttempt++) {
          try {
            opts.onStatus?.("reviewer final verdict");
            // Package 18 Phase A: suppress thinking immediately on synthAttempt 0
            // for multi-round reviews (maxRounds >= 2) or after any length-cut
            // (and always on retry synthAttempt 1).
            if (synthAttempt > 0 || maxRounds >= 2 || lengthCutOccurred) {
              api.provider.suppressThinkingForNextRequest?.();
            }
            if (synthAttempt === 0) {
              messages.push({
                role: "user",
                content:
                  "Tool budget reached — do NOT call any more tools and do NOT emit <tool_call> tags. Deliver your crisp final verdict in PLAIN TEXT now: " +
                  "PASS (no issues) or ISSUES FOUND with exact file:line findings based on everything you inspected.",
              });
            } else {
              messages.push({
                role: "user",
                content:
                  "Your previous synthesis lacked an explicit PASS or ISSUES FOUND verdict (or leaked tool markup). Output ONLY plain text starting with `PASS:` or `ISSUES FOUND:` — zero XML/tool tags.",
              });
            }
            const synth = native
              ? await api.provider.chatTools(messages, [], reviewSignal)
              : await api.provider.chatAuto(messages, () => { }, reviewSignal);
            const finalVerdict = (synth?.content ?? "").trim();
            if (finalVerdict && !isCorruptReviewerOutput(finalVerdict) && hasExplicitReviewerVerdict(finalVerdict)) {
              return { summary: finalVerdict.slice(0, SUMMARY_CAP), rounds, aborted: false };
            }
          } catch { /* fall through to honest mechanical fallback */ break; }
        }
      }
      if (timedOut && !opts.signal?.aborted) return timeoutFallback(rounds);
      const safeLast = lastContent && hasExplicitReviewerVerdict(lastContent) ? lastContent.slice(0, SUMMARY_CAP) : "";
      return {
        summary: safeLast
          ? safeLast + "\n[reviewer budget exhausted]"
          : buildMechanicalFallbackReport(opts.cwd, changed),
        rounds,
        aborted: false,
      };
      } finally {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onParentAbort);
      }
    },
  };

  return api;
}

/* ── PARALLEL WORKERS: ISOLATED GIT WORKTREE CODING WORKERS ───────────────
 * Opt-in for Cloud APIs / multi-slot servers (`subagents.mode === "parallel"`).
 * Spawns up to `maxWorkers` (2..3) bounded coding workers concurrently, each
 * inside its own isolated `git worktree` (via src/worktree.ts) so edits never
 * collide. Returns per-worker summaries & branch names to the coordinator. */
const WORKER_TOOLS_LIST = [
  "read",
  "write",
  "edit",
  "list",
  "glob",
  "grep",
  "walk",
  "ast_read",
  "find_symbol",
  "find_references",
  "diagnostics",
  "run_tests",
] as const;

export interface ParallelWorkerTask {
  name: string;
  task: string;
}

export interface WorkerOutcome {
  name: string;
  branch?: string;
  ok: boolean;
  rounds: number;
  diffSummary: string;
  summary: string;
}

export interface ParallelWorkersOpts {
  cfg: Config;
  cwd: string;
  tasks: ParallelWorkerTask[];
  signal?: AbortSignal;
  onStatus?: (msg: string) => void;
  approve?: (toolName: string, args: Record<string, unknown>) => Promise<boolean>;
  maxRoundsPerWorker?: number;
  providerFactory?: (cfg: Config) => LLMProvider;
}

export function makeWorktreeName(cleanName: string, idx: number): string {
  const safe = String(cleanName || `worker-${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 32) || `worker-${idx + 1}`;
  return `${safe}-${idx}-${crypto.randomBytes(3).toString("hex")}`;
}

export async function runParallelWorkers(opts: ParallelWorkersOpts): Promise<{ summary: string; workers: WorkerOutcome[] }> {
  const cap = opts.cfg.subagents?.maxWorkers === 3 ? 3 : 2;
  const isolate = opts.cfg.subagents?.isolateWorktrees !== false;
  const maxRounds = opts.maxRoundsPerWorker ?? 10;
  const slice = opts.tasks.slice(0, cap);

  const workerTools = TOOLS.filter((t) => (WORKER_TOOLS_LIST as readonly string[]).includes(t.spec.name));
  const workerToolNames = workerTools.map((t) => t.spec.name).join(", ");
  const workerSchemas = buildSchemas(workerTools);
  const revCfg = buildRoleConfig(opts.cfg, resolveReviewer(opts.cfg));
  const native = revCfg.nativeTools !== false;

  interface PreparedWorker {
    spec: ParallelWorkerTask;
    idx: number;
    cleanName: string;
    wtName: string;
    workDir: string;
    branch?: string;
    usedWorktree: boolean;
  }

  // Pre-provision worktrees BEFORE execution so that if worktree creation fails
  // (e.g., non-git workspace or unborn HEAD), multiple shared-workspace workers
  // never race concurrently on the exact same directory via Promise.all.
  const prepared: PreparedWorker[] = [];
  for (let idx = 0; idx < slice.length; idx++) {
    const spec = slice[idx];
    const cleanName = String(spec.name || `worker-${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 32) || `worker-${idx + 1}`;
    const wtName = makeWorktreeName(cleanName, idx);
    let workDir = opts.cwd;
    let branch: string | undefined;
    let usedWorktree = false;

    if (isolate) {
      try {
        const wt = await createWorktree(opts.cwd, wtName);
        workDir = wt.path;
        branch = wt.branch;
        usedWorktree = true;
      } catch {
        // Fallback cleanly when workspace is not a git repo (or has no commits yet)
        workDir = opts.cwd;
      }
    }
    prepared.push({ spec, idx, cleanName, wtName, workDir, branch, usedWorktree });
  }

  const runPrepared = async (p: PreparedWorker): Promise<WorkerOutcome> => {
    const { spec, idx, cleanName, wtName, workDir, branch, usedWorktree } = p;

    opts.onStatus?.(`worker ${cleanName}: started${branch ? ` (${branch})` : ""}`);
    const provider = opts.providerFactory ? opts.providerFactory(opts.cfg) : createProvider(opts.cfg);
    const sys =
      `You are an autonomous coding worker ("${cleanName}") inside CanAgent. ` +
      `Complete ONLY your assigned slice inside your working directory (${workDir}) using: ${workerToolNames}. ` +
      `Stay strictly within your assigned files, verify your work with diagnostics/run_tests, and end with a compact factual summary of files changed and test results.`;
    const messages: ChatMessage[] = [
      { role: "system", content: sys },
      { role: "user", content: spec.task },
    ];

    const execCall = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const tool = workerTools.find((t) => t.spec.name === name);
      if (!tool) return `ERROR: worker tool "${name}" is not available.`;
      const ctx: ToolContext = {
        cwd: workDir,
        approve: opts.approve ?? (async () => true),
        signal: opts.signal,
      };
      try {
        const r = await tool.run(args, ctx);
        return (r.output || "(empty result)").slice(0, TOOL_RESULT_CAP);
      } catch (err) {
        return `ERROR: ${err instanceof Error ? err.message : String(err)}`.slice(0, TOOL_RESULT_CAP);
      }
    };

    let rounds = 0;
    let lastContent = "";
    try {
      for (; rounds < maxRounds; rounds++) {
        if (opts.signal?.aborted) {
          return { name: cleanName, branch, ok: false, rounds, diffSummary: "aborted", summary: "Worker aborted." };
        }
        opts.onStatus?.(`worker ${cleanName}: round ${rounds + 1}/${maxRounds}`);
        let content = "";
        let calls: Array<{ name: string; args: Record<string, unknown>; id?: string }> = [];
        const workerToolSet = new Set(workerTools.map((t) => t.spec.name));
        if (native) {
          const choice = await provider.chatTools(messages, workerSchemas, opts.signal);
          ({ content, calls } = parseSubagentCalls(choice, true, workerToolSet));
        } else {
          const choice = await provider.chatAuto(messages, () => { }, opts.signal);
          ({ content, calls } = parseSubagentCalls(choice, false, workerToolSet));
        }
        lastContent = content;
        if (!calls.length) {
          rounds++;
          break;
        }
        if (native) {
          messages.push({ role: "assistant", content, toolCalls: calls.map((c) => ({ id: c.id ?? `w${idx}-${rounds}-${c.name}`, name: c.name, args: c.args })) });
          for (const c of calls) {
            const out = await execCall(c.name, c.args);
            messages.push({ role: "tool", content: out, tool_call_id: c.id ?? `w${idx}-${rounds}-${c.name}` });
          }
        } else {
          const results = [];
          for (const c of calls) {
            const out = await execCall(c.name, c.args);
            results.push(`<mresult tool="${c.name}">\n${out}\n</mresult>`);
          }
          messages.push({ role: "assistant", content });
          messages.push({ role: "user", content: results.join("\n\n") });
        }
      }
    } catch (err) {
      return {
        name: cleanName,
        branch,
        ok: false,
        rounds,
        diffSummary: "error",
        summary: `Worker error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 800),
      };
    }

    let diffSummary = "shared workspace";
    if (usedWorktree) {
      try {
        const d = await diffWorktree(opts.cwd, wtName);
        diffSummary = d.split("\n").slice(0, 6).join(" | ").slice(0, 240);
      } catch {
        diffSummary = `worktree ${wtName}`;
      }
    }
    opts.onStatus?.(`worker ${cleanName}: done (${rounds}r)`);
    return {
      name: cleanName,
      branch: usedWorktree ? wtName : undefined,
      ok: true,
      rounds,
      diffSummary,
      summary: (lastContent || "Completed.").slice(0, 1200),
    };
  };

  const workers: WorkerOutcome[] = new Array(prepared.length);
  const isolatedWorkers = prepared.filter((p) => p.usedWorktree);
  const sharedWorkers = prepared.filter((p) => !p.usedWorktree);

  const runSharedSequentially = async () => {
    if (sharedWorkers.length > 1) {
      opts.onStatus?.(
        `⚠ git worktree isolation unavailable — running ${sharedWorkers.length} shared-workspace workers sequentially to prevent concurrent file races`,
      );
    }
    for (const p of sharedWorkers) {
      workers[p.idx] = await runPrepared(p);
    }
  };

  await Promise.all([
    ...isolatedWorkers.map(async (p) => {
      workers[p.idx] = await runPrepared(p);
    }),
    runSharedSequentially(),
  ]);
  const lines = workers.map(
    (w) =>
      `### Worker: ${w.name} (${w.ok ? "OK" : "FAILED"}, ${w.rounds}r${w.branch ? `, worktree: ${w.branch}` : ""})\n` +
      `Diff: ${w.diffSummary}\n${w.summary}`,
  );
  const tail = workers.some((w) => w.branch)
    ? `\n\nNext: inspect each worktree with \`worktree(action="diff", name="...")\` and merge with \`worktree(action="merge", name="...")\`, then run tests.`
    : "";
  return {
    summary: (`Parallel workers report (${workers.filter((w) => w.ok).length}/${workers.length} succeeded):\n\n` + lines.join("\n\n") + tail).slice(0, 3900),
    workers,
  };
}

/* ── Phase 4.2: Dual-Role Architectural Contract Planner ──────────────────
 * Single-shot, read-only blueprint generator riding `resolvePlanner(cfg)`
 * (roles.planner > dualRole fallback/advisor > main with elevated reasoning).
 * Runs ONCE before execution on substantial tasks so a fast local Executor
 * writes every file against ONE shared set of file paths, IDs, CSS selectors,
 * data-* hooks, exports, and API schemas — preventing cross-file drift. */
export interface ContractPlannerOpts {
  cfg: Config;
  task: string;
  workspaceMap: string;
  cwd: string;
  signal?: AbortSignal;
  onStatus?: (msg: string) => void;
  timeoutMs?: number;
}

const CONTRACT_PLANNER_CAP = 2200;

const CONTRACT_PLANNER_SYSTEM =
  "You are a concise Software Architect producing a pre-execution INTERFACE CONTRACT for a coding agent.\n" +
  "Do NOT write full file implementations and do NOT call tools. Output ONLY a compact contract (under 1800 chars) with these exact sections:\n" +
  "1. FILES: ordered list of files to create/modify with each file's single responsibility.\n" +
  "2. SHARED CONTRACTS: exact cross-file names that MUST match verbatim across files " +
  "(HTML element #ids / .classes / data-* attributes / CSS theme selectors, exported functions/classes/signatures, REST routes & JSON fields).\n" +
  "3. VERIFICATION: exact concrete checks to prove every requirement works end-to-end.\n" +
  "Keep it concrete, dense, and zero-fluff.";

export function createContractPlanner(opts: ContractPlannerOpts): {
  run(): Promise<string | null>;
  provider: LLMProvider;
} {
  const ep = resolvePlanner(opts.cfg);
  const planCfg = buildRoleConfig(opts.cfg, ep);
  const timeoutMs = opts.timeoutMs === undefined ? 45_000 : opts.timeoutMs;

  const api = {
    provider: createProvider(planCfg) as LLMProvider,
    async run(): Promise<string | null> {
      if (opts.signal?.aborted) return null;
      const ctrl = new AbortController();
      const onParentAbort = () => ctrl.abort();
      opts.signal?.addEventListener("abort", onParentAbort, { once: true });
      const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
      try {
        opts.onStatus?.(`planner: drafting cross-file contracts (${ep.model})`);
        const mapSlice = (opts.workspaceMap || "").slice(0, 3000);
        const userMsg =
          `Task:\n${opts.task.trim().slice(0, 2000)}\n` +
          (mapSlice ? `\nWorkspace context:\n${mapSlice}` : "");
        const messages: ChatMessage[] = [
          { role: "system", content: CONTRACT_PLANNER_SYSTEM },
          { role: "user", content: userMsg },
        ];
        const choice = await api.provider.chatAuto(messages, () => {}, ctrl.signal);
        const raw = (choice?.content ?? "").trim();
        if (raw.length < 40 || DEGENERATE_FINAL_RE.test(raw)) return null;
        return raw.slice(0, CONTRACT_PLANNER_CAP);
      } catch {
        return null;
      } finally {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onParentAbort);
      }
    },
  };
  return api;
}
