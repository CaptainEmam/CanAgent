import type { AgentUi, ParsedToolCall } from "../agent/agent";
import type { ToolStreamPreview, ToolStreamPreviewRow } from "../agent/tool-stream-diff";
import { diffForEdit, diffForWrite, type DiffRow } from "../diff";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getCwd } from "../runtime";

export type ServerEvent =
  | { type: "start" }
  /** TL: every stream/round carries a stable server id — the UI keys its
   *  timeline blocks by it, so a block is created once and updated in
   *  place, never re-created or moved. */
  | { type: "assistant-delta"; text: string; id?: string }
  | { type: "assistant-round"; text: string; thinking?: string; id?: string }
  | { type: "round-start"; id?: string }
  | { type: "thinking-delta"; text: string; id?: string }
  | {
      type: "tool-stream-diff";
      key: string;
      name: "write" | "edit";
      path: string;
      append?: boolean;
      added: number;
      removed: number;
      bytes: number;
      previewRows?: ToolStreamPreviewRow[];
    }
  | { type: "assistant-message"; text: string }
  | { type: "tool-start"; name: string; args: Record<string, unknown>; id: string }
  | { type: "tool-status"; id: string; msg: string }
  | { type: "tool-done"; id: string; meta?: object }
  | { type: "tool-error"; id: string; error: string }
  | {
      type: "approval-request";
      id: string;
      kind: string;
      summary: string;
      /** ROADMAP 1.6: what WILL change, shown before the user decides */
      preview?: { add: number; del: number; created?: boolean; rows: DiffRow[] };
    }
  | { type: "warn"; msg: string }
  | { type: "final"; text: string }
  | { type: "done"; stopped: boolean; outcome?: string; mode?: "build" | "plan" }
  | { type: "usage"; requests: number; retries: number; tokensIn: number; tokensOut: number }
  | { type: "reflection-triggered" }
  | { type: "task-plan"; state: { objective: string; files: string; nextStep: string; openIssue: string } | null }
  | { type: "fatal"; error: string };

type Emitter = (ev: ServerEvent) => void;

/**
 * AgentUi implementation that streams everything to the desktop/web client
 * and parks tool-approval requests until the user answers in the UI.
 */
export class ServerUi implements AgentUi {
  private toolCounter = 0;
  private roundCounter = 0;
  private streamCounter = 0;
  private roundId = "";  // id of the round in progress (thought blocks)
  private streamId = ""; // id of the assistant text stream in progress (text blocks)
  private pendingApproval: { id: string; resolve: (ok: boolean) => void } | null = null;

  private activeToolIds = new Map<string, { name: string; args: Record<string, unknown> }>();

  constructor(private emit: Emitter) {}

  static approvalSummary(call: ParsedToolCall): string {
    if (call.name === "bash") return String(call.args.command ?? "");
    if (call.name === "computer_window" && String(call.args.action ?? "").toLowerCase() === "launch") {
      const cmd = String(call.args.command ?? "").trim();
      const scope = typeof call.args._scope === "string" && call.args._scope.trim() ? `\n${call.args._scope.trim()}` : "";
      return `Launch GUI app: ${cmd}${scope}`;
    }
    // dynamic workflows: the SCRIPT is the decision the user confirms — the
    // formal confirmation window shows it, not a 200-char JSON glance
    if (call.name === "create_workflow" || call.name === "amend_workflow" || call.name === "fill_workflow_hole" || call.name === "eval_workflow_snippet") {
      const head = call.name === "fill_workflow_hole" ? "HOLE FILL BODY" : call.name === "eval_workflow_snippet" ? "WORKFLOW SNIPPET" : "WORKFLOW SCRIPT";
      const src =
        typeof call.args.script === "string" && call.args.script.trim()
          ? call.args.script
          : typeof call.args.code === "string" && call.args.code.trim()
            ? call.args.code
            : `[script file: ${String(call.args.path ?? call.args.saved_name ?? "?")}]`;
      return `${head}${call.args.name ? ` — ${String(call.args.name)}` : ""}\n${src}`;
    }
    return String(call.args.path ?? JSON.stringify(call.args).slice(0, 200));
  }

  assistantStreamStart() {
    let closed = false;
    // TL: one stable id per text stream (one per round). Captured locally so
    // a late onDelta can never be stamped with a newer stream's id.
    this.streamId = `s${++this.streamCounter}`;
    const streamId = this.streamId;
    return {
      onDelta: (d: string) => {
        if (!closed) this.emit({ type: "assistant-delta", text: d, id: streamId });
      },
      end: () => {
        closed = true;
      },
    };
  }

  /** Called by the agent when a full assistant message arrives (non-stream fallback). */
  assistantMessage(text: string) {
    this.emit({ type: "assistant-message", text });
  }

  toolStarted(name: string, args: Record<string, unknown>) {
    const id = `t${++this.toolCounter}`;
    this.activeToolIds.set(id, { name, args });
    this.emit({ type: "tool-start", name, args, id });
    return id;
  }

  private currentToolId(): string {
    // fallback for legacy callers — use the last started
    let last = "";
    for (const id of this.activeToolIds.keys()) last = id;
    return last;
  }

  private matchToolId(name?: string, args?: Record<string, unknown>): string {
    if (name && args) {
      for (const [id, entry] of this.activeToolIds) {
        if (entry.name === name && entry.args === args) return id;
      }
    }
    if (name) {
      for (const [id, entry] of this.activeToolIds) {
        if (entry.name === name) return id;
      }
    }
    return this.currentToolId();
  }

  toolStatus(msg: string) {
    const id = this.currentToolId();
    if (id) this.emit({ type: "tool-status", id, msg: msg.slice(0, 400) });
  }

  toolDone(name: string, args: Record<string, unknown>, truncated: boolean, meta?: object) {
    const id = this.matchToolId(name, args);
    if (id) {
      this.activeToolIds.delete(id);
      this.emit({ type: "tool-done", id, ...(meta ? { meta } : {}) });
      if (truncated) this.emit({ type: "warn", msg: "tool output truncated" });
    }
  }

  toolError(name: string, message: string, args?: Record<string, unknown>) {
    const id = this.matchToolId(name, args);
    if (id) {
      this.activeToolIds.delete(id);
      this.emit({ type: "tool-error", id, error: message.slice(0, 600) });
    }
  }

  warn(msg: string) {
    this.emit({ type: "warn", msg });
  }

  /** Park until POST /api/approve arrives. ROADMAP 1.6: write/edit approvals
   *  carry a diff PREVIEW — the user sees what WILL change before deciding.
   *  browser/computer = native plugin mutating actions (summary card only). */
  approveTool(kind: "bash" | "write" | "edit" | "browser" | "computer" | "workflow" | "mcp" | "skill", call: ParsedToolCall): Promise<boolean> {
    // If an earlier approval was still parked, settle it as denied so its
    // awaiting caller never hangs forever.
    if (this.pendingApproval) {
      const stale = this.pendingApproval.resolve;
      this.pendingApproval = null;
      stale(false);
    }
    const id = `a${++this.toolCounter}_${crypto.randomBytes(6).toString("hex")}`;
    const summary = ServerUi.approvalSummary(call);
    this.emit({
      type: "approval-request",
      id,
      kind,
      // workflow scripts are long — the confirmation window carries the whole
      // script (capped, still readable); other tools keep the 500-char glance
      summary: summary.slice(0, /workflow/.test(call.name) ? 4000 : 500),
      ...(kind === "write" || kind === "edit" ? { preview: this.previewDiff(kind, call) } : {}),
    });
    return new Promise((resolve) => {
      // TTL (deep dive 2026-11-15): a parked approval nobody answers must not
      // hold the tool queue forever — settle denied after 120s and say so.
      // /api/stop and turn end still cancel it earlier via the same resolve.
      const ttl = setTimeout(() => {
        if (this.pendingApproval?.id !== id) return;
        this.pendingApproval = null;
        this.warn("approval timed out after 120s — treated as denied (call the tool again if you still need it)");
        resolve(false);
      }, 120_000);
      this.pendingApproval = {
        id,
        resolve: (ok) => {
          clearTimeout(ttl);
          resolve(ok);
        },
      };
    });
  }

  /** Compute the would-be diff for a pending write/edit approval. Best-effort:
   *  any read/diff failure → no preview (the summary still shows the path). */
  private previewDiff(kind: "write" | "edit", call: ParsedToolCall):
    { add: number; del: number; created?: boolean; rows: DiffRow[] } | undefined {
    try {
      const p = String(call.args.path ?? "");
      if (!p) return undefined;
      if (kind === "edit") {
        const oldStr = String(call.args.oldString ?? "");
        const newStr = String(call.args.newString ?? "");
        const meta = diffForEdit(oldStr, newStr, 1, 1);
        return meta ? { add: meta.add, del: meta.del, rows: meta.diff } : undefined;
      }
      const content = String(call.args.content ?? "");
      let oldText: string | undefined;
      const abs = path.isAbsolute(p) ? p : path.join(getCwd(), p);
      if (fs.existsSync(abs)) {
        try { oldText = fs.readFileSync(abs, "utf8"); } catch { oldText = undefined; }
      }
      const meta = diffForWrite(content, oldText);
      return { add: meta.add, del: meta.del, created: meta.created, rows: meta.diff };
    } catch {
      return undefined;
    }
  }

  /** Resolve a pending approval from the UI. */
  answerApproval(id: string, ok: boolean): boolean {
    if (this.pendingApproval && this.pendingApproval.id === id) {
      const resolve = this.pendingApproval.resolve;
      this.pendingApproval = null;
      resolve(ok);
      return true;
    }
    return false;
  }

  hasPendingApproval(): boolean {
    return this.pendingApproval !== null;
  }

  /** Cancel any parked approval immediately (e.g. on user /api/stop or turn end)
   *  so the awaiting tool call unblocks and the turn can settle cleanly. */
  cancelPendingApproval(): boolean {
    if (!this.pendingApproval) return false;
    const resolve = this.pendingApproval.resolve;
    this.pendingApproval = null;
    resolve(false);
    return true;
  }

  renderMarkdown(text: string) {
    this.emit({ type: "assistant-message", text });
  }

  /** The agent's final CLEAN text for this round (protocol noise already
   *  stripped server-side) — the UI replaces its accumulated raw deltas so
   *  tel leaks / channel words never stay on screen. thinking = the harmony
   *  reasoning channel (capped) for the collapsible 🧠 Thought block. */
  assistantRound(text: string, thinking?: string) {
    // id = THIS round's text stream — the UI maps the clean round text onto
    // that stream's last text block (in-place update, append-only timeline)
    this.emit({
      type: "assistant-round", text,
      ...(thinking ? { thinking } : {}),
      ...(this.streamId ? { id: this.streamId } : {}),
    });
  }

  /** A new agent-loop iteration is calling the model — the UI arms its live
   *  🧠 Thinking timer for the round's latency. */
  roundStart() {
    this.activeToolIds.clear();
    this.roundId = `r${++this.roundCounter}`;
    this.emit({ type: "round-start", id: this.roundId });
  }

  /** Live reasoning delta from a streaming native round — the 🧠 thought
   *  card shows the model's analysis as it is produced (anti-silence). */
  thinkingDelta(text: string) {
    this.emit({ type: "thinking-delta", text, ...(this.roundId ? { id: this.roundId } : {}) });
  }

  /** Live streaming diff preview while the model streams `write`/`edit` tool arguments. */
  toolStreamPreview(preview: ToolStreamPreview) {
    this.emit({
      type: "tool-stream-diff",
      key: preview.key,
      name: preview.name,
      path: preview.path,
      ...(preview.append ? { append: true } : {}),
      added: preview.added,
      removed: preview.removed,
      bytes: preview.bytes,
      ...(preview.previewRows.length ? { previewRows: preview.previewRows } : {}),
    });
  }

  /** STRUCTURED REFLECTION: the churn verdict armed the analysis gate. */
  reflectionTriggered() {
    this.emit({ type: "reflection-triggered" });
  }

  taskPlanUpdated(state: { objective: string; files: string; nextStep: string; openIssue: string } | null) {
    this.emit({ type: "task-plan", state });
  }
}
