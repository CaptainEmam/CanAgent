# SKILL: git-workflow — version safety for you AND the user's repo
<!-- Trigger: commits, undo, versioning, "save my work", git operations -->

## THE TWO REPOS (never confuse them)
1. **YOUR safety net (automatic)**: `.canagent/snapshots.git` — a shadow repo. EVERY landed write/edit batch is committed there AUTOMATICALLY. You do nothing; it just exists.
2. **THE USER'S repo** (`.git` if they have one): theirs. NEVER init/add/commit/branch/reset/push in it unless the task explicitly asks for git operations.

## UNDO / RECOVERY
3. Undo your last batch: UI button or `POST /api/undo` — reverts exactly one snapshot, byte-perfect.
4. "What changed between batches?" → `snap_diff` (read-only — never checkout).
5. Lost work is IMPOSSIBLE by design: sessions are versioned, deletes go to trash, every batch is snapshotted. Never delete files to "recover" anything.

## WHEN THE TASK ASKS FOR REAL GIT
6. Commit messages: imperative, subject ≤72 chars, what+why. `git add <specific files>` — never blind `add -A` in the user's repo.
7. NEVER: `reset --hard` on the user's repo, force-push, delete branches, touch their history — propose the command and let the user decide.
8. Respect their `.gitignore` as-is (node_modules/.venv/.sessions never belong in history).

## BEFORE DESTRUCTIVE ANYTHING
9. A snapshot exists → state it ("your work is snapshotted at batch N") → then act. Safety net first, courage second.
