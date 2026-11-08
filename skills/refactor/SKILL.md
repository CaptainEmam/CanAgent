# SKILL: refactor — restructuring WITHOUT breaking behavior
<!-- Trigger: refactor, restructure, clean up, improve code structure -->
<!-- Live-proven: E06 failed here — read this before the first change -->

## THE LAW: refactor = tests stay IDENTICAL
1. BASELINE GREEN FIRST (`run_tests` full). NEVER refactor a red suite — fix first, restructure second.
2. Read the ENTIRE target file + its tests + its callers (grep) BEFORE the first change. Partial reads cause partial refactors.
3. ONE transformation per edit, tests after each step. Never mix "behavior fix" + "structure change" in one step — they must be separate, verifiable steps.

## STEP LADDER (each step = edit → run_tests targeted → green → next)
4. Extract duplicate logic → verify. 5. Rename for clarity → verify. 6. Move/reorganize → verify. 7. Split oversized functions → verify.
8. Dead code: remove ONLY what grep proves unreferenced — say what you grepped.

## BUDGET DISCIPLINE (the E06 failure: green verify but incomplete work = FAIL)
9. Before starting: list the refactor steps explicitly (plan tool). Estimate: 1 step ≈ 2-3 rounds.
10. Budget running low (past ~70% of rounds)? → LAND the completed steps (they are green and safe), report HONESTLY: "steps 1-3 of 5 landed, tests green; remaining: 4-5". Never abandon mid-transformation with the code in a half-state.
11. Public contracts (function signatures, exports, API shapes) change ONLY if the task explicitly says so.

## RED FLAGS = STOP
- Tests need changing to pass a refactor → you changed behavior, not structure. Revert the step.
- "I'll fix the callers later" → no. Every caller updates in the same step, or the step is not done.
