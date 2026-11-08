# SKILL: debugging — diagnostic-first error elimination
<!-- Trigger: any task involving errors, failures, tracebacks, "it doesn't work", test failures -->

## THE LAW: diagnose BEFORE you treat
1. REPRODUCE first — one command that prints the FULL untruncated error:
   - Import/startup errors: `python -c "import app.main"` (exact failing module from the traceback)
   - Test failures: `pytest -x --tb=long -q` and READ the first frames completely
2. ONE hypothesis per round. It worked → done. It failed → change STRATEGY, not just the hypothesis.
3. Read the first 6 traceback lines only — they name the exact file:line:symbol. Edit THAT spot, nothing else.
4. Never invent oldString — read the file, copy the text EXACTLY (line numbers in read output are decoration).
5. Same error survives 2 attempts? STOP guessing. Run a decisive diagnostic, state "file:line:symbol" in one line, make ONE targeted edit.
6. ImportError → the ENVIRONMENT is the problem, not the code. NEVER fix it by rewriting the same file (live-proven: 8 wasted rounds doing exactly that).
7. Failed attempts do not count as work. An edit that didn't land = nothing happened.

## KNOWN TRAPS (live-proven, pre-solved)
- SQLite locked → another connection is open; add `timeout=30` to connect() or close the holder
- bcrypt 5.x breaks passlib → pin `bcrypt==4.0.1`
- aiosqlite non-daemon thread hangs exit → dispose engine + explicit loop close
- httpx AsyncClient against app → use ASGITransport, NOT a real port
- pytest exit code 5 → ZERO tests collected: your files don't match `test_*.py` — WRITE the tests first
- pytest collects 0 from tests/ → add `__init__.py` or run `python -m pytest` from project root (PYTHONPATH)
- port already in use → find the holder PID (netstat -ano), kill exactly that PID, never the tree

## ROUND RHYTHM
diagnose (bash) → read the named spot (read) → ONE targeted edit → verify (bash) → next.
Never batch a diagnosis and a fix guess in the same round — the fix must cite the diagnosis.
