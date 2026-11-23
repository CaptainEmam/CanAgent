# SKILL: code-writing — professional authoring discipline
<!-- Trigger: writing or editing any code file -->

## BATCH DISCIPLINE (live-proven: giant one-shot writes are where everything breaks)
1. Max 2 write/edit calls per round → then run something to verify → next batch.
2. Read BEFORE any edit — the exact current text is your oldString. Inventing it burns a round.
3. Incomplete file? Write it complete. Splitting into chunks is allowed — validate syntax ONLY after the final chunk (ignore intermediate syntax notes).
4. Call the `plan` tool FIRST (before your first `write`/`edit`) with planned files marked `pending` — every planned file must actually exist before your final summary.

## QUALITY LAWS
5. When writing async code: every `await` on network/queue/WS IO gets an explicit timeout (`asyncio.wait_for(..., 2.0)` style). No unbounded awaits, no fire-and-forget without task references.
6. Single source of truth per logic — duplicated constants/rules WILL drift. Extract once, import everywhere.
7. When writing async tests: keep a shared event loop for app + tests (`pytest-asyncio`); no mixed loop policies.
8. Match the codebase's existing style — same naming, same comment density, same idioms. Read a neighboring file first.
9. Fix forward, never delete-to-undo. Destructive deletes on project folders are blocked anyway.

## SELF-CHECK BEFORE CLAIMING DONE
- ruff/node --check notes in the write result → fix them NOW (they are the next test failure).
- Every file in the plan exists (list/walk to confirm).
- The code you wrote is the code that ran: tests/executions quoted from REAL outputs only.
