# SKILL: windows-cmd — shell discipline on cmd.exe
<!-- Trigger: any bash tool call on Windows -->

## SYNTAX LAWS (the lint rejects violations BEFORE execution — read its hint, rewrite once)
1. Double quotes ONLY. Single quotes, `$()`, `${}`, backticks are cmd.exe poison.
2. Discard to `NUL` (never `/dev/null`). Chains with `&&`. `2>&1` redirection is valid.
3. Do NOT assume Unix binaries (`ls`, `cat`, `rm`, `mv`, `cp`, `grep`, `head`, `tail`, `tee`, `xargs`) exist on PATH — `cmd.exe` does not ship them and the Windows linter rejects missing ones. ALWAYS prefer CanAgent's native tools (`read`, `grep`, `list`, `walk`, `glob`).
4. Environment variables: `%VAR%` (cmd) — never `${VAR}`.
5. Setting env for one command: `set PYTHONPATH=. && pytest tests/` (no export).

## PROCESS MANAGEMENT
6. Find who holds a port: `netstat -ano | findstr :PORT` → last column = PID → `taskkill /F /PID <pid>` (+ `/T` for the tree).
7. NEVER kill by image name blindly — kill the exact PID you identified.
8. Background servers: `start "" /B python -m uvicorn ...` — the harness tracks spawned ports and tears them down at turn end. Still: quote the health-check you ran.
9. format / diskpart / mkfs / shutdown are refused by safety policy — never attempt.
10. Recursive deletes (`rd /s`, `del /s`) on project folders are BLOCKED (cache dirs only) — fix forward with edit/write instead.

## PYTHON ON WINDOWS
11. `python -m pytest` beats bare `pytest` (PATH-proof). Project venv is already on PATH by the harness.
12. Output is UTF-8-forced by the harness — mojibake means the CHILD program chose its own encoding, not a harness bug.
13. Long-running commands: pass a `timeout` (seconds) — default 120s, minimum 60s.
