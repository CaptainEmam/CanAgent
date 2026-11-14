# ADR-002: Goal Drift Fix — GOAL ANCHOR V2 + OBJECTIVE GUARD (ACCEPTED behind flags, default OFF)

- **Status:** Accepted — bench-proven (phase 3, compressed multi-task bench)
- **Date:** 2026-11-14
- **Author:** CanAgent
- **Deciders:** project owner + bench report (compressed-session bench, 2 runs)
- **Scope:** `cfg.goalAnchorV2` and `cfg.objectiveGuard` flags,
  `src/agent/goal-anchor.ts`, `src/agent/objective-guard.ts` (both standalone
  pure modules), the wiring in `src/agent/agent.ts` (turn start, execToolCall,
  teardown, fitToBudget pinning, Tier2 ledger prompt), and the bench harness
  `.test/compressed-bench.live.cjs`.

## Context

Multi-task sessions under compaction pressure drifted off-goal in a specific,
reproducible way (bench 0, live): the pinned objective was the FIRST user
message of the session, and the Tier2 ledger prompt said "OBJECTIVE: what the
user ORIGINALLY asked" — so after every compaction the model was steered BACK
to task 1. Observed live: a compressed session (12k budget) rebuilt T1 during
T3's turn and declared completed without doing T2/T3 → **false-completed 2/3**.

Two failure layers were identified and fixed separately:

1. **Direction (goal anchor)** — WHERE the objective points. The anchor and
   the ledger objective must track the CURRENT task, not the session's first.
2. **Honesty (objective guard)** — VERIFICATION that a "completed" claim has
   disk-touching evidence. A completion with zero tool events matching the
   names the user asked for is a probable false-completed.

## Implementation (two phases, both reviewed + flag-pinned)

1. **Phase 1 — GOAL ANCHOR V2** (`73f976a`): pure reducer
   `rotateGoalAnchor` — the anchor rotates to every NEW real user message
   (≥20 chars, not a resume word); the previous task is archived into a
   `COMPLETED TASKS` line (cap 8). `fitToBudget` pins the LATEST real user
   message (legacy pins the first); the Tier2 ledger prompt corrects its
   OBJECTIVE to the current task + the completed list. Single-task sessions
   are byte-identical (latest == first). Behind `cfg.goalAnchorV2`.
2. **Phase 2 — OBJECTIVE GUARD** (`cac2904`): pure module
   `objective-guard.ts` — `extractTaskTokens` pulls file names (known
   extensions; rejects `e.g`/`v2.5`) and function names (call-style,
   snake_case, camelCase, backticked) from the user message;
   `evidenceMatch` compares them against THIS turn's tool events
   (write/edit paths, bash commands, pyrun code, slash-normalized); on a
   `turnOutcome === "completed"` turn with zero matching evidence: ONE warn
   (session cap **2**) + a bounded task-ledger entry (cap 20). Chat/question
   turns (`CHAT_ONLY_RE`, trailing `?`) are never judged. **No workspace
   rollback, no prompt/history injection.** Behind `cfg.objectiveGuard`.
3. **Phase 3 — bench harness** (`72d1c01`): `.test/compressed-bench.live.cjs`
   — ONE session, three interleaved tasks (T1 calc.py/add2 → T2
   words.py/count_words → T3 stats.py/median3), `AGENT_CTX_TOKENS=12000`
   forces Tier1/Tier2 compaction deterministically while the real server
   keeps its full window; per-task rounds/tokensIn/outcome/writes/
   crossTaskWrites/diskTruth (real python asserts) + direct Tier2-ledger
   probe. Flag OFF = literal no-op, pinned by tests (loop.test sections
   30–33, 55 assertions across both features).

## Measurement (compressed multi-task bench, flags ON, live llama.cpp Qwen3.6-35B-A3B)

| Metric | Baseline (flags OFF, bench 0) | Treatment (flags ON) — run 1 / run 2 |
|---|---|---|
| completed | 1/3 | **3/3 / 3/3** |
| false-completed | **2/3** | **0/3 / 0/3** |
| diskTruth (python asserts) | — | ✓✓✓ / ✓✓✓ |
| cross-task writes (T3 → T1/T2 files) | yes (rebuilt T1) | **none / none** |
| guard warns | — (feature absent) | 0 / 0 — correct: all turns evidenced |
| Tier2 ledger objective | first task | **current task** (live: words.py, not calc.py) |

The guard's silence is the CORRECT verdict — the false-completed class it
targets is "claimed done without touching the named files", and in both runs
every turn physically touched its named files (all ledger entries `evidenced`).

## Decision

1. **Both flags stay default OFF in `DEFAULTS`** until real-world usage
   (the declared next stage of the project) justifies flipping them —
   flipping is a one-line config change, both paths fully tested in both
   states.
2. **The bench path is CLOSED as of this ADR.** The founding stage of the
   agent is complete: Flush, Recovery Ladder, Evidence Card, Scope Rule,
   Compaction, and now Goal Drift are implemented, measured, and locked.
   Future re-measurement of goal drift reuses
   `.test/compressed-bench.live.cjs` unchanged (`--flags-off` arm included
   for regression comparisons; the historical 2/3 baseline stays the bench-0
   documentation — no rerun needed).
3. **Guard design law (durable):** the objective guard is an HONESTY layer,
   not a safety layer — it may warn, never roll back, never rewrite prompts,
   and its notify budget is hard-capped at 2 per session.

## Notes

- Run JSONs land in `.test/evals/results/compressed-bench/`
  (gitignored by repo law — local artifacts; the numbers above are the
  durable record).
- Run 2's T3 took 23 rounds (advisory-mode wandering, one command-loop
  redirect) before completing with disk truth — pre-existing behavior,
  out of this ADR's scope; logged as an EARLY WARNING for a future review
  of advisory-mode round economy.
