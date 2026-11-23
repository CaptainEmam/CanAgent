# SKILL: fastapi-build — canonical FastAPI/SQLAlchemy-async project
<!-- Trigger: building a new FastAPI/API/backend project from scratch, or extending one -->
<!-- Live-proven: this exact path produced the first GREEN build (2/2 pytest) -->

## CANONICAL LAYOUT (create in THIS order — no exploration needed)
```
<project>/
  app/
    __init__.py
    database.py     # engine + SessionLocal(async) + Base + get_db dependency
    models.py       # SQLAlchemy 2.0 models (one class per table)
    schemas.py      # Pydantic v2 models (Create/Read per entity)
    auth.py         # password hashing (passlib CryptContext) + token helpers
    main.py         # FastAPI app + routers + lifespan
  tests/
    __init__.py
    test_api.py     # httpx AsyncClient + ASGITransport
  requirements.txt
```

## FILE ORDER & TEMPLATES
1. `database.py`: `create_async_engine(..., echo=False)` + `async_sessionmaker` + `async def get_db()` yielding sessions with `try/finally dispose`.
2. `models.py`: one class per entity, `Column(Integer, primary_key=True, index=True)` style; enums as `Enum(as_string=True)`-friendly `str` subclasses.
3. `schemas.py`: Pydantic v2 — `model_config = ConfigDict(from_attributes=True)` on read models.
4. `auth.py`: `CryptContext(schemes=["bcrypt"])` — pin `bcrypt==4.0.1` in requirements (5.x breaks passlib).
5. `main.py`: routers included; NEVER `@app.on_event` (deprecated) — use `lifespan=` context manager.
6. `tests/test_api.py`: pytest-asyncio + `httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")`; session fixture yields a transaction, rolls back after.

## PITFALLS (each one burned real rounds — pre-solved here)
- aiosqlite hangs at exit → dispose engine in lifespan shutdown + `pytest.ini` with `asyncio_mode = auto`
- role enums: define ONCE in models, import into schemas — never redefine
- passlib/bcrypt mismatch → see #4
- DEPENDENCY WIRING (bench 07/11 — burned a whole run): every DB param MUST be exactly `db: AsyncSession = Depends(get_db)`. NEVER write `db: AsyncSession = None  # injected later` — FastAPI raises FastAPIError("Invalid args for response field! AsyncSession") and the WHOLE import chain dies (every test errors at once)
- SYNC/ASYNC MIXING (bench 07/11 — the core-logic killer): in async SQLAlchemy EVERY `db.execute(...)` needs `await`; a helper doing DB work must be `async def` AND every call site awaits it. `'coroutine' object has no attribute 'scalar_one_or_none'` = this exact bug
- PARTIAL-FIX CASCADE: fixing one bug often reveals the NEXT missing import — expect the cascade and fix imports in the SAME edit as the fix that surfaced them
- tests importing `app.*` fail → run pytest from project root (PYTHONPATH), never cd into app/
- registering routes before app creation order matters: lifespan first, routers after

## VERIFICATION RHYTHM
models → schemas → auth → main → tests → `run_tests` (baseline) → fix → full green → teardown any spawned server.
Write 2 files per round max; run an import check after each pair (`python -c "import app.main"`).

## ASYNC TEST SCAFFOLD (pytest-asyncio + SQLAlchemy 2.0)
- `pytest.ini` in project root:
  ```ini
  [pytest]
  asyncio_mode = auto
  asyncio_default_fixture_loop_scope = session
  ```
- In `tests/conftest.py`, ALWAYS import all model classes BEFORE `Base.metadata.create_all` (otherwise `Base.metadata` is empty and no tables are created), and dispose the async engine on fixture teardown.
- Fixtures are injected as test parameters (`async def test_x(client):`), never called as `async with client()`.
