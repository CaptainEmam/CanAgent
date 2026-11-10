# SKILL: testing — proof-driven verification
<!-- Trigger: writing tests, running tests, "verify", before claiming any task done -->

## THE RHYTHM (use the run_tests tool — it knows the framework and the right command)
1. BASELINE FIRST: before your first edit on an existing project, run the full suite (`run_tests` full). You must know what was green BEFORE you touched anything.
2. TARGETED LOOP: after editing `path/file.py` → `run_tests { "path": "path/file.py" }` (its related tests only — fast feedback).
3. FULL before DONE: the final claim requires the FULL suite green — targeted passing is NOT completion.
4. Quote REAL evidence: "1 passed in 0.02s" from the actual output. Never paraphrase a result you didn't see.

## WRITING TESTS (live-proven conventions)
5. Python: files named `test_*.py` under `tests/` — otherwise pytest collects NOTHING (exit 5).
6. Async FastAPI tests: `httpx.AsyncClient` + `ASGITransport(app=app)` — never bind a real port.
7. One assert-intent per test; factory fixtures over duplicated setup; factory must NOT be async (live bug: async factory broke 14 tests).
8. NEVER weaken a test to make it pass. Never delete a failing test. If the TEST is wrong, fix the test and say so explicitly.

## ASYNC (pytest-asyncio) — THE PROVEN SCAFFOLD (live RCA 10/11: 60 agent rounds died on this)
Write this scaffold ONCE, correctly, before writing any async test — 12 blind conftest rewrites never converged; this exact shape does:
11. `pytest.ini` in the project ROOT (non-negotiable — its absence was the root cause):
    ```ini
    [pytest]
    asyncio_mode = auto
    asyncio_default_fixture_loop_scope = session
    ```
12. `tests/conftest.py` — engine + tables ONCE, session-scoped, on the SAME loop as the tests:
    ```python
    import pytest_asyncio
    from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker
    from app.database import Base
    from app.models import User, Project, Task  # MUST import models BEFORE create_all —
                                                # without it Base.metadata is EMPTY and
                                                # create_all silently creates NOTHING
    @pytest_asyncio.fixture(scope="session")
    async def test_engine():
        engine = create_async_engine("sqlite+aiosqlite:///./test.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield engine
        await engine.dispose()
    ```
13. DIAGNOSTIC LAW: a diagnostic script that imports `Base` but not the models module lies to you ("Tables: []" with a healthy codebase). Every diagnostic that inspects the schema must import the models FIRST, then check `list(Base.metadata.tables.keys())` — and only then trust anything it prints.
14. Fixtures are consumed as arguments, NOT called: `def test_x(client)` then use `client` — writing `async with client()` on a fixture yields `'async_generator' object does not support the async context manager protocol`.

## WHEN RED AFTER GREEN
9. `run_tests` full was green, now red? → `snap_diff` (last green batch vs newest) shows the EXACT edits that broke it. Fix those, don't guess.
10. Test failed but the code is right? → the TEST drifted from the contract — reconcile explicitly, never silently.
