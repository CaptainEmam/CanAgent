/* ── Phase 1a (refactor plan, session RCA 10/11): ROUND-CONTEXT BUILDER ──
 * Extracted VERBATIM from run() — the per-round prompt-window construction:
 * emergency-window tier, fitToBudget compaction, and the three post-compaction
 * anchors (task state / session files / plan-required note). Zero logic
 * changes: every branch, comment and splice index is the original code.
 * Ownership: this module OWNS prompt-window assembly — new context layers go
 * here, never back into run(). */
import type { ChatMessage } from "../providers/openai";
import { estimateMessagesTokens } from "../tokens";

/** Compress one OLD tool-result message deterministically (head + tail +
 * omission marker). Error-bearing tails are preserved — the exit-code line
 * and test summaries live at the END of outputs. */
const TOOL_RESULT_KEEP = 1100; // chars kept for a compressed tool result
export function compressToolMsg(content: string): string {
  if (content.length <= TOOL_RESULT_KEEP * 2) return content;
  const head = content.slice(0, TOOL_RESULT_KEEP);
  const tail = content.slice(-Math.floor(TOOL_RESULT_KEEP / 2));
  const omitted = content.length - TOOL_RESULT_KEEP - Math.floor(TOOL_RESULT_KEEP / 2);
  return head + `\n…(${omitted} chars of this old tool output compressed — re-run the tool if you need it again…)\n` + tail;
}

/** Verbatim from agent.ts (was a private method): orphan tool results are
 *  dropped, tool-call-carrying assistants without results are severed — the
 *  pair-integrity the harmony Jinja template demands. */
export function sanitizeToolPairs(msgs: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "tool") {
      const prev = out[out.length - 1];
      if (!prev || prev.role !== "assistant" || !prev.toolCalls?.length) continue; // orphan → drop
      out.push(m);
      continue;
    }
    if (m.role === "assistant" && m.toolCalls?.length) {
      let j = i + 1;
      let tools = 0;
      while (j < msgs.length && msgs[j].role === "tool") { j++; tools++; }
      if (tools === 0) { out.push({ ...m, toolCalls: undefined }); continue; } // sever gracefully
      out.push(m);
      continue;
    }
    out.push(m);
  }
  return out;
}

/** SESSION-FILES RENDER CAP (final audit P2): the sessionFiles Map is
 *  uncapped and was rendered IN FULL into every round's anchor and the
 *  post-compaction note — a 500-file session inflated each prompt. Every
 *  other ledger is capped (goal anchor ≤8, objective ledger ≤20, snapledger
 *  ≤200); keep the NEWEST entries here (Map iteration = insertion order). */
export const SESSION_FILES_RENDER_CAP = 12;
export function renderSessionFiles(sessionFiles: Map<string, "created" | "edited">): string {
  const entries = [...sessionFiles.entries()];
  const kept = entries.slice(-SESSION_FILES_RENDER_CAP);
  const hidden = entries.length - kept.length;
  return (
    kept.map(([f, st]) => `${f} (${st})`).join(", ") +
    (hidden > 0 ? ` … (+${hidden} older session files — use walk/list for the full set)` : "")
  );
}

export interface TaskStateLike {
  objective: string;
  files: string;
  nextStep: string;
  openIssue: string;
}

export interface RoundBaseOpts {
  history: ChatMessage[];
  /** emergency-window tier active (run() flips it after repeated dead rounds) */
  emergencyWindow: boolean;
  /** real tool calls executed so far this turn (drives the plan-required note) */
  turnToolCalls: number;
  /** session-created files: path → "created" | "edited" (compaction anchor) */
  sessionFiles: Map<string, "created" | "edited">;
  /** the model's own plan state (null → plan-required note once tools ran) */
  taskState: TaskStateLike | null;
  /** pre-rendered task-state anchor string (agent.taskStateAnchor()) */
  anchor: string;
  /** effective token budget for this round (agent.tokenBudget()) */
  tokenBudget: number;
  /** fitToBudget stays agent-owned (ledger/compaction state lives there) */
  fitToBudget: (history: ChatMessage[], budget: number) => Promise<ChatMessage[]>;
}

/** Build the per-round prompt window. VERBATIM from run(): the
 *  emergency-window tier, the fitToBudget compaction, then the three
 *  anchors spliced right under the system prompt. */
export async function buildRoundBase(opts: RoundBaseOpts): Promise<ChatMessage[]> {
  const { history, emergencyWindow, turnToolCalls, sessionFiles, taskState, anchor, tokenBudget, fitToBudget } = opts;
  const base = (() => {
    if (!emergencyWindow) return null;
    const sys = history.filter((m) => m.role === "system");
    const rest2 = history.filter((m) => m.role !== "system");
    const firstTask = rest2.find((m) => m.role === "user" && !m.content.startsWith("<mresult") && !m.content.startsWith("["));
    const tail = sanitizeToolPairs(rest2.slice(-4)).map((m) =>
      m.role === "tool" || (m.role === "user" && m.content.startsWith("<mresult"))
        ? { ...m, content: compressToolMsg(m.content) }
        : m,
    );
    return [...sys, ...(firstTask && !tail.includes(firstTask) ? [firstTask] : []), ...tail];
  })() ?? sanitizeToolPairs(await fitToBudget(history, tokenBudget));
  // TASK STATE ANCHOR (ROADMAP 1.1): injected AFTER compaction, right
  // under the system prompt — the model can never lose its place, even
  // in a fully compacted request.
  if (anchor) {
    base.splice(base[0]?.role === "system" ? 1 : 0, 0, { role: "user", content: anchor });
  } else if (sessionFiles.size > 0 && base.length < history.length) {
    // Even if the model hasn't called `plan` yet, never let compaction
    // erase its knowledge of which files it already created in this session.
    base.splice(base[0]?.role === "system" ? 1 : 0, 0, {
      role: "user",
      content:
        "[SESSION FILES ON DISK — already created/edited in this session; do NOT recreate them from scratch]\n" +
        renderSessionFiles(sessionFiles),
    });
  }
  // PLAN COMPLIANCE (live 31/10: gpt-oss charged into fixes and ignored
  // the plan-first instruction): a short standing note in the anchor slot
  // until the model records its state ONCE. It vanishes the moment the
  // plan tool fires — same enforcement shape as [verification required].
  if (!taskState && turnToolCalls > 0) {
    base.splice(base[0]?.role === "system" ? 1 : 0, 0, {
      role: "user",
      content:
        "[plan required] You have executed tool calls but recorded NO task state. Call the plan tool THIS round " +
        "(objective / per-file statuses / next step / open issue), then continue working. The state is what keeps you oriented after compaction.",
    });
  }
  return base;
}

/** Round-start token estimate (verbatim: run() assigned this right after
 *  building the base window). */
export function estimateRoundTokens(base: ChatMessage[]): number {
  return estimateMessagesTokens(base);
}
