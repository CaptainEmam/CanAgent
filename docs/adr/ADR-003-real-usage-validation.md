# ADR-003: Real-Usage Validation Campaign — BENCHMARKS CLOSED, FLAGS ARMED IN PRODUCTION

- **Status:** Accepted — the agent is declared production-ready
- **Date:** 2026-11-14
- **Author:** CanAgent
- **Deciders:** project owner + 9 documented real-usage runs
- **Scope:** the validation stage of the CanAgent agent loop; the armed
  `goalAnchorV2` + `objectiveGuard` flags (per ADR-002's flip condition);
  `.test/real-task-runner.cjs` (with `|||` multi-task mode) as the
  production monitoring tool; `.test/{bugfix-env,edit-bounce-env,json-escape-env,marathon-env}`
  as committed validation fixtures.

## Context

ADR-002 closed the benchmark path with the goal-drift fix proven
(false-completed 2/3 → 0/3 under forced compaction). Its flip condition —
"real-world usage justifies arming the flags" — was executed as a
STRUCTURED validation campaign: nine monitored production-style runs
(live llama.cpp, Qwen3.6-35B-A3B, flags ON, no env overrides), each
watched round-by-round through `real-task-runner.cjs`.

## The campaign (chronological)

| # | Scenario | wall / rounds | Result |
|---|---|---|---|
| 1 | smoke: create module + pytest | 32s / 7 | 2/2 pytest, evidence-green |
| 2 | edit existing files (edit vs write) | 43s / 11 | pure-edit, zero bounces |
| 3 | bug fix (injected `a+b` for `a*b`) | 31s / 8 | fixed ROOT CAUSE, tests untouched |
| 4 | multi-file + dependency wiring | 48s / 9 | 5/5 pytest, ordered deps, zero import errors |
| 5 | two tasks in ONE session (T1→T2) | 78s / 17 | anchor rotated T1→T2, zero drift |
| 6 | 20-file repair marathon | 304s / 27 | 0/20 → 20/20, first LIVE collapse-ladder recovery |
| 7 | edit-bounce sabotage (15 injected rejections) | 91s / 12 | 5/5 via write-escape — matches the harness's own write-after-edit-failure doctrine |
| 8 | JSON/regex escaping nightmare | 123s / 18 | 3/3, pure-edit, self-corrected real bounces (read→fix) |
| 9 | three-task marathon (T1→T2→T3, chained deps) | 139s / 22 | 5/5, double anchor rotation, zero drift |

## Findings (all live, all monitored)

1. **goalAnchorV2 works in production exactly as it worked on the bench:**
   double rotation (T1→T2→T3) with correct archiving into COMPLETED TASKS;
   T2 built on T1's exports and T3 audited T2's shape — no drift, no
   rebuilding of finished tasks.
2. **objectiveGuard is honest and quiet:** every turn with real evidence
   scored `evidenced`; zero false warns across 9 campaigns. One blind spot
   was found and FIXED (scope-rule phrasing "لا تنشئ ملفات جديدة" collided
   with CHAT_ONLY_RE → task-verb override, `d3896ac`).
3. **The recovery ladder fired LIVE for the first time** (run 6, round 26:
   tool-in-thought leak) and recovered in ONE attempt — by design.
4. **Real compaction did NOT fire naturally** in any production session
   (real n_ctx = 32768 → verbatim window ≈ 26k tokens; even the 20-file and
   3-task marathons stayed below it). The compressed bench (ADR-002) remains
   the compaction-pressure proof. The runner now prints direct tier2
   evidence for future sessions.
5. **Under false edit rejections (sabotage, run 7)** the model switches to
   whole-file `write` after repeated failures — consistent with the
   harness's own `forceWriteOnlyForFile` doctrine, not rogue behavior.
   Documented as known model behavior, deliberately NOT changed.

## Decision

1. **The validation stage is CLOSED.** Every scenario class (create, edit,
   bug-fix, multi-file, multi-task memory, escaping, sabotage, marathon)
   has been measured green. No further synthetic validation tasks are
   scheduled; new work is production work.
2. **The flags are ARMED for production** — `goalAnchorV2: true` +
   `objectiveGuard: true` shipped in `canagent.config.json` (gitignored
   local config) and documented ON in `canagent.config.example.json`
   (`ac5dfe2`).
3. **Production bugs policy:** any real-world failure (escaping pain,
   guard misfire, loop, memory lapse) is treated as a PRODUCTION BUG —
   fixed through the same reviewed-commit process, with a runner artifact
   (`real-task-*.json`) as the evidence. The validation fixtures stay in
   `.test/*-env/` as regression material.
4. **Runner law:** production sessions run under `.test/real-task-runner.cjs`
   monitoring (round timeline, tool details, guard ledger, tier2 probe,
   watchdog) — measurement without interference.

## Notes

- Run JSON artifacts land in `.test/evals/results/` (gitignored by repo
  law); the numbers in this ADR are the durable record.
- Early warnings carried forward: advisory-mode round economy (ADR-002);
  the runner's per-task round attribution in multi-task JSON reports is
  cosmetic-broken (global counter is authoritative).
- Harness layers kept untouched during the campaign except the two
  reviewed fixes: runner instrumentation (`6584565`) and the guard
  chat-skip override (`d3896ac`).
