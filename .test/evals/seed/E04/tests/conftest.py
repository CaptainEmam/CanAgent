"""Seed test infrastructure — dispose the async engine at session end.

aiosqlite 0.22.1 spawns a NON-DAEMON thread per connection; if the SQLAlchemy
pool still holds connections when the interpreter exits, the process hangs
forever (pytest finishes, the shell never returns). Disposing the engine at
session teardown closes every pooled connection and lets the process exit.
"""
import asyncio

import pytest

from app.database import engine


@pytest.fixture(scope="session", autouse=True)
def _dispose_engine_at_exit():
    yield
    try:
        asyncio.run(engine.dispose())
    except Exception:
        pass
