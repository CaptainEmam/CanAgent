/* ── Phase 1b (refactor plan, session RCA 10/11): ROUND EXECUTOR ─────────
 * The live-execution machinery of one assistant round, moved VERBATIM from
 * run(): the streaming <mtool> scanner (blocks execute the moment they close,
 * while the model is still writing), the intra-message duplicate gate, the
 * batching-law counter shared between the live scan and the final pass, and
 * the ordered execution queue.
 * Ownership: this class OWNS round execution mechanics — new scan/exec
 * behavior goes here, never back into run(). Every threshold, regex and
 * comment is the live-proven original. */
import type { NativeToolCall } from "../providers/openai";
import { parseOneTool, callSignature, type ParsedToolCall } from "./toolparse";

/** A tool output deferred until the assistant message is fully assembled.
 *  (moved VERBATIM from agent.ts — also consumed by pushToolResult there) */
export interface DeferredResult {
  name: string;
  output: string;
  /** bash command was a test-suite run → head+tail truncation at push time */
  test?: boolean;
  /** present when the call came from the NATIVE tool_calls protocol (harmony) */
  native?: NativeToolCall;
}

/** Explicit NOT-executed result for a write/edit call held back by the
 *  batching law — the model must NEVER believe a held call landed.
 *  (moved VERBATIM from agent.ts) */
export function batchHeldNote(call: ParsedToolCall): string {
  return (
    `[batching law] This ${call.name} call was NOT executed this round (at most 2 file writes/edits run per round). ` +
    `The file was NOT created or modified by this call. Work in small verified batches: ` +
    `re-issue the remaining calls in the NEXT round, and run the tests (or a quick python -c import check) between batches. ` +
    `Held call: ${call.name} ${JSON.stringify(call.args?.path ?? "")}`
  );
}

export interface RoundScannerDeps {
  gemmaFamily: boolean;
  harmonyFamily: boolean;
  supervisorGuards: boolean;
  /** the UI stream handle — display deltas only; acc keeps the raw text */
  stream: { onDelta(d: string): void };
  /** agent-owned executor (kept as a seam so the scanner stays import-light) */
  execToolCall: (
    call: ParsedToolCall,
    collect: DeferredResult[] | undefined,
    roundOutputs: string[],
    native: NativeToolCall | undefined,
    signal?: AbortSignal,
  ) => Promise<void>;
  /** live per-executed-call hook (run() counts turnToolCalls with it) */
  onLiveCall: () => void;
  signal?: AbortSignal;
}

export class RoundScanner {
  /** tool outputs deferred until the assistant message is fully assembled */
  readonly collect: DeferredResult[] = [];
  /** closed blocks the strict parse rejected (final pass may repair them) */
  readonly failedBlocks: string[] = [];
  /** every call executed this round (for the round-level repeat guard) */
  readonly roundCalls: ParsedToolCall[] = [];
  /** every output produced this round (order matches execution) */
  readonly roundOutputs: string[] = [];
  /** a duplicate was refused execution — feedback is sent ONCE at round end */
  dupSkipped = false;
  /** batching-law held counter (warned once per round by run()) */
  mutatingHeld = 0;
  /** raw streamed text (protocol markers INCLUDED — scanning needs them) */
  acc = "";
  /** how far the scanner consumed acc — run() scans only the leftover tail */
  scanPos = 0;

  private mutatingExecuted = 0;
  private writesExecuted = 0;
  private readonly perFileEdits = new Map<string, number>();
  private execQueue: Promise<void> = Promise.resolve();
  private readonly dupSeen = new Map<string, number>();
  private headStripDone: boolean;
  private readonly deps: RoundScannerDeps;

  /** Smart mutating batching law:
   *  - Full-file `write` stays capped at 2/round (prevents giant truncated dumps).
   *  - Surgical `edit` allows up to 4 distinct files/round (at most 2 edits to
   *    the SAME file, and at most 4 total mutating calls/round) so multi-file
   *    refactors don't waste extra LLM round-trips. */
  private canAdmitMutation(call: ParsedToolCall): boolean {
    if (!this.deps.supervisorGuards) return true;
    const isWrite = call.name === "write";
    const isEdit = call.name === "edit";
    if (!isWrite && !isEdit) return true;
    if (isWrite) {
      if (this.writesExecuted >= 2 || this.mutatingExecuted >= 2) return false;
      return true;
    }
    const target = typeof call.args.path === "string" ? call.args.path.trim().replace(/\\/g, "/").toLowerCase() : "";
    const sameFileCount = target ? (this.perFileEdits.get(target) ?? 0) : 0;
    if (sameFileCount >= 2) return false;
    if (this.mutatingExecuted >= 4) return false;
    return true;
  }

  private recordMutation(call: ParsedToolCall): void {
    const isWrite = call.name === "write";
    const isEdit = call.name === "edit";
    if (!isWrite && !isEdit) return;
    this.mutatingExecuted++;
    if (isWrite) this.writesExecuted++;
    if (isEdit && typeof call.args.path === "string") {
      const target = call.args.path.trim().replace(/\\/g, "/").toLowerCase();
      if (target) this.perFileEdits.set(target, (this.perFileEdits.get(target) ?? 0) + 1);
    }
  }

  constructor(deps: RoundScannerDeps) {
    this.deps = deps;
    // harmony: Kobold decodes the FINAL channel WITHOUT markers — the reply
    // can arrive GLUED to the channel word ("finalتم إنشاء…"). Strip that
    // head from the live display (acc keeps raw text; scanning unaffected).
    this.headStripDone = !deps.harmonyFamily || deps.gemmaFamily;
  }

  /** Intra-message repeat gate (VERBATIM): the round-level guard only compares
   *  whole rounds — identical failing calls repeated WITHIN one streamed
   *  message are invisible to it (real case: 29 identical failing edits in
   *  ONE reply). Cap identical (tool + targeted signature) calls at 2. */
  private dupGate = (call: ParsedToolCall): boolean => {
    const key = callSignature(call);
    const n = this.dupSeen.get(key) ?? 0;
    if (n >= 2) return false;
    this.dupSeen.set(key, n + 1);
    return true;
  };

  /** Shared final-pass admission gate (VERBATIM semantics): the batching-law
   *  counter is SHARED between the live scanner and the final pass — both
   *  execute calls for this round. "execute" → caller runs it; "held" →
   *  caller pushes batchHeldNote; "skipped" → duplicate, nothing lands. */
  admitFinal(call: ParsedToolCall): "execute" | "held" | "skipped" {
    if (!this.dupGate(call)) {
      this.dupSkipped = true; // final-pass duplicates are skipped too
      return "skipped";
    }
    // BATCHING LAW (final-pass path: native tool_calls + recovered calls —
    // the scanner counter is shared). Read-only tools are never capped.
    const mutating = call.name === "write" || call.name === "edit";
    if (mutating && !this.canAdmitMutation(call)) {
      this.mutatingHeld++;
      return "held";
    }
    if (mutating) this.recordMutation(call);
    this.roundCalls.push(call);
    return "execute";
  }

  /** Wait for any tool execution still in flight when the stream ended. */
  drain(): Promise<void> {
    return this.execQueue;
  }

  /** VERBATIM from run()'s onDelta closure: display cleanup (family channel
   *  markers), head strip, then the live scan — every CLOSED <mtool> block
   *  parses and executes immediately through the ordered queue. */
  onDelta = (d: string): void => {
    const { gemmaFamily, harmonyFamily } = this.deps;
    // harmony/gemma models may leak channel markers into streamed text — hide
    // them from the LIVE display only; acc keeps the raw text for scanning
    let dd = gemmaFamily
      ? d
          .replace(/<\|?(?:turn|think|tool|tool_call|tool_response|channel|")\|?>/gi, "")
          .replace(/<\/html\s*>/gi, "")
      : harmonyFamily
        ? d.replace(/<\|[^|>\n]{1,40}\|>/g, "")
        : d;
    if (!this.headStripDone && dd) {
      dd = dd.replace(/^(?:assistant)?final(?=[A-Za-z\u0600-\u06FF])/, "");
      if (dd) this.headStripDone = true;
    }
    this.deps.stream.onDelta(dd);
    this.acc += d;
    while (true) {
      const open = this.acc.indexOf("<mtool>", this.scanPos);
      if (open === -1) break;
      const close = this.acc.indexOf("</mtool>", open + 7);
      if (close === -1) break; // block still streaming — wait for its end
      const inner = this.acc.slice(open + 7, close);
      this.scanPos = close + 8;
      const call = parseOneTool(inner);
      if (call) {
        if (!this.dupGate(call)) {
          this.dupSkipped = true; // not executed, not pushed — feedback comes once at the end
          continue;
        }
        // BATCHING LAW (live scanner path): writes capped at 2/round; surgical
        // edits allow up to 4 distinct files (max 2 on same file).
        const mutScan = call.name === "write" || call.name === "edit";
        if (mutScan && !this.canAdmitMutation(call)) {
          this.mutatingHeld++;
          // the held note MUST land in this position — a queue failure here
          // would leave the call silently unaccounted for
          this.execQueue = this.execQueue
            .then(() => { this.collect.push({ name: call.name, output: batchHeldNote(call) }); })
            .catch((e) => {
              this.collect.push({ name: call.name, output: `${batchHeldNote(call)}\n(held-note queue error: ${String((e as Error)?.message ?? e)})` });
            });
          continue;
        }
        if (mutScan) this.recordMutation(call);
        this.roundCalls.push(call);
        this.deps.onLiveCall();
        this.execQueue = this.execQueue
          .then(() => this.deps.execToolCall(call, this.collect, this.roundOutputs, undefined, this.deps.signal))
          .catch(() => {}); // execToolCall reports its own errors
      } else {
        // unparsable block — DO NOT let it vanish: the final pass below
        // can still repair it (or send protocol feedback about it).
        this.failedBlocks.push(inner);
      }
    }
  };
}
