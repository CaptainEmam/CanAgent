"""Hidden oracle for E02 (Notes API) — contract pinned in the task text."""
import asyncio
import sys

from fastapi.testclient import TestClient

try:
    from app.main import app
    from app.database import engine, Base
except Exception as e:
    print("ORACLE NOTES FAIL: cannot import app.main:", e)
    sys.exit(1)


async def _ensure_tables():
    # Defensive: the agent's app may only create tables on a startup event
    # (TestClient without `with` never fires it) or use its own DB lifecycle.
    # create_all is idempotent and never drops anything.
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


try:
    asyncio.run(_ensure_tables())
except Exception as e:
    print(f"ORACLE NOTES WARN: create_all failed ({e}) — continuing")

c = TestClient(app)
r = c.post("/notes/", json={"title": "or1", "body": "hello world", "tags": ["a"]})
assert r.status_code == 201, f"create -> {r.status_code}: {r.text}"
nid = r.json()["id"]
r = c.get("/notes/", params={"q": "hello"})
assert r.status_code == 200 and any(n["id"] == nid for n in r.json()), f"search: {r.text}"
r = c.get(f"/notes/{nid}")
assert r.status_code == 200, f"get by id: {r.text}"
r = c.patch(f"/notes/{nid}", json={"tags": ["b"]})
assert r.status_code == 200 and r.json()["tags"] == ["b"], f"patch: {r.text}"
r = c.delete(f"/notes/{nid}")
assert r.status_code == 200, f"delete: {r.text}"
r = c.get(f"/notes/{nid}")
assert r.status_code == 404, f"get after delete -> {r.status_code}"
print("ORACLE NOTES OK")
