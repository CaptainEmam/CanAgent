# SKILL: testing — proof-driven verification
<!-- Trigger: writing tests, running tests, "verify", before claiming any task done -->

## THE RHYTHM (use the run_tests tool — it knows the framework and the right command)
1. BASELINE FIRST: before your first edit on an existing project, run the full suite (`run_tests` full). You must know what was green BEFORE you touched anything.
2. TARGETED LOOP: after editing `path/file.py` → `run_tests { "path": "path/file.py" }` (its related tests only — fast feedback).
3. FULL before DONE: the final claim requires the FULL suite green — targeted passing is NOT completion.
4. Quote REAL evidence: "1 passed in 0.02s" from the actual output. Never paraphrase a result you didn't see.

## WRITING TESTS (live-proven conventions)
5. Python: files named `test_*.py` under `tests/` — otherwise pytest collects NOTHING (exit 5).
6. Async FastAPI tests: `httpx.AsyncClient` + `ASGITransport(app=app)` — never bind a real port. (For full FastAPI/SQLAlchemy async conftest scaffolding, load the `fastapi-build` skill.)
7. GUI / interactive apps (Tkinter, CustomTkinter, PySide6, CLI `input()`): ALWAYS mock modal dialogs (`tkinter.messagebox.showerror/showinfo/ask*`, `filedialog`) and never call `mainloop()` inside headless unit tests — an unmocked modal popup hangs `pytest` until timeout.
8. One assert-intent per test; factory fixtures over duplicated setup; factory must NOT be async (live bug: async factory broke 14 tests).
9. NEVER weaken a test to make it pass. Never delete a failing test. If the TEST is wrong, fix the test and say so explicitly.

## WHEN RED AFTER GREEN
10. `run_tests` full was green, now red? → `snap_diff` (last green batch vs newest) shows the EXACT edits that broke it. Fix those, don't guess.
11. Test failed but the code is right? → the TEST drifted from the contract — reconcile explicitly, never silently.
