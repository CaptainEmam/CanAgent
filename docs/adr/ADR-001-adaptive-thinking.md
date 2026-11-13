# ADR-001: Adaptive Thinking — REJECTED (flag shipped, default OFF)

- **Status:** Accepted decision — experiment CANCELLED
- **Date:** 2026-11-13
- **Author:** CanAgent
- **Deciders:** project owner + bench report (n=10 per arm)
- **Scope:** `cfg.adaptiveThinking` flag, `src/agent/adaptive-thinking.ts`, the
  wiring in `src/agent/agent.ts` (outcome-reconcile feed), the
  `AGENT_ADAPTIVE_THINKING` env override, and the collapse-ladder OR semantics.

## Context

A token-cost optimization attempt (المقترح أ، bench 0): suppress the thinking
channel on consecutive clean MECHANICAL rounds (post-tool, failure-free),
keeping it ON for exploration and after any failure (sticky). The hypothesis:
the thinking channel burns ~2/3 of generation (live: 806 thinking deltas vs
420 content deltas in one run), so hiding it on mechanical rounds saves
tokens and wall time.

Implementation shipped across three reviewed phases:

1. **Phase 1** (`2a5684a`): pure predicate — suppress NEXT round ⟺ no sticky
   failure AND ≥1 clean tool round (`src/agent/adaptive-thinking.ts`,
   standalone reducer + controller, 18 unit assertions).
2. **Phase 2** (`f119c1f`): wiring behind `cfg.adaptiveThinking` (default
   **OFF**), fed at the outcome-reconcile point, OR semantics with the
   collapse-recovery ladder (the adaptive path never clears the ladder's
   one-shot arming), spy-verified: flag OFF → suppression armed ZERO times.
3. **Harness** (`3a99192`): `AGENT_ADAPTIVE_THINKING` env override in
   `loadConfig` so the bench drives BOTH arms through the SAME runtime path
   (no fake injection).

## Measurement (bench: task "make hello.py 20 lines", n=10 per arm)

| Metric | Control (flag OFF) | Treatment (flag ON) |
|---|---|---|
| Rounds — mean | 6.2 | **7.2 (+16%)** |
| Rounds — range / p90 | 4–9 / 8 | 4–11 / **9** |
| tokensOut — mean | 2881.9 | 2922.0 (**+1.4% — NO savings**) |
| wallMs — mean | 67.6s | 67.1s (noise) |
| diskTruth | 9/10 | 9/10 |
| false-completed | 1 | 1 |
| collapse recoveries | 0 | 0 |
| edit bounces | 2 | 1 |

Bench harness: `%TEMP%` fixture workspaces, flag via env override, full
per-run events + telemetry archived with the report.

## Outcome

**CANCELLED per the pre-registered rule:** rounds increased (mean +16%,
p90 +1) AND token savings were nil (+1.4% vs the ≥20% bar) — even before
considering the bounce criterion.

## Why it failed (root cause, archived)

The hypothesis was wrong for this class of tasks: at `reasoning: low` the
thinking channel on SMALL tasks is already thin (whole-turn tokensOut ≈ 2.9k),
so suppressing it on mechanical rounds saved ~nothing — while the
round-to-round sampling change (thinking off + the removed reasoning_effort)
appears to have made the model's path slightly LONGER (+1 round on average).
Adaptive thinking may still pay off for heavier tasks at `reasoning:
medium/high` where the thinking channel is genuinely fat — untested here,
deliberately out of scope.

## Decision

1. **The flag stays `adaptiveThinking: false` (default OFF).** The shipped
   code remains as an ARCHIVE — dormant behind the flag, never removed
   (the predicate, the wiring, the OR semantics with the collapse ladder,
   and the env override are all reviewed and tested; flipping the flag is a
   one-line config change if future evidence justifies it).
2. **Never enable it for micro-tasks.** Any future re-measurement must use
   the same pre-registered criteria (rounds mean/p90 must not increase; ≥20%
   token savings required) at n ≥ 10 per arm.
3. The three ACCEPTED mechanisms from the same effort remain in production:
   session flush before done (`c4679d7`), evidence-gated completion
   (`ef0c9a7`), collapse-recovery ladder (`6699887`), flush hard-cap
   (`009bc00`), per-field telemetry truncation (`f646363`), SCOPE rule 17
   (`563e45f`), REMOVED-LINES report (`b073ba8`), evidence card (`5bd39c6`).

## Notes

- The recovery-ladder's generic-nudge tail (after ladder exhaustion, the old
  continuation nudges inject empty assistant rows into context) is logged as
  an EARLY WARNING for a future review — out of scope here.
- `<|mask_start|>` tokenizer provenance: observed live (A-2 round 3), exact
  template definition NOT verified — do not claim it without reading the
  GGUF metadata.
