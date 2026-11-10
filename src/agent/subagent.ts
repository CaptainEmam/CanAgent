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

import { OpenAIProvider, type ChatMessage } from "../providers/openai";
import { isGemmaModel } from "../gemma";
import { TOOLS } from "../tools";
import { extractToolCalls } from "./toolparse";
import { resolveExplorer } from "./roles";
import type { Config } from "../config";
import type { ToolContext } from "../types";

const MAX_ROUNDS = 8;
const SUMMARY_CAP = 2400;      // main loop caps tool output at 4000 — stay well under
const TOOL_RESULT_CAP = 4000;  // mirror agent.ts pushToolResult cap
const READ_ONLY = ["read", "list", "glob", "grep", "walk"] as const;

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

export function createSubagent(opts: SubagentOpts): { run(): Promise<SubagentResult>; provider: OpenAIProvider } {
  const maxRounds = opts.maxRounds ?? MAX_ROUNDS;
  // Phase 3: the explorer role rides its own endpoint when roles.explorer is
  // configured — otherwise the main config, byte-identical to the old path.
  // The wire-protocol law applies to the RESOLVED model: the explorer's own
  // family decides native/text mode (a qwen explorer on a gpt-oss main loop
  // must run text, and vice versa).
  const ep = resolveExplorer(opts.cfg);
  const subCfg: Config = { ...opts.cfg, baseURL: ep.baseURL, apiKey: ep.apiKey, model: ep.model };
  const harmonyModel = /\b(gpt-oss|harmony)\b/i.test(subCfg.model);
  const gemmaModel = isGemmaModel(subCfg.model);
  const native = harmonyModel || gemmaModel ? opts.cfg.nativeTools !== false : opts.cfg.nativeTools === true;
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
    provider: new OpenAIProvider(subCfg) as OpenAIProvider,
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
          content = (choice?.content ?? "").trim();
          calls = (choice?.toolCalls ?? []).map((c) => ({ name: c.name, args: c.args, id: c.id }));
        } else {
          const choice = await api.provider.chatAuto(messages, () => {}, opts.signal);
          content = (choice?.content ?? "").trim();
          calls = extractToolCalls(content);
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
