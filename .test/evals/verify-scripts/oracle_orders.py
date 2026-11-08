"""Hidden oracle for E10 (Inventory & Orders) — contract pinned in the task text."""
import asyncio
import sys

from fastapi.testclient import TestClient

try:
    from app.main import app
    from app.database import engine, Base
except Exception as e:
    print("ORACLE ORDERS FAIL: cannot import app.main:", e)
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
    print(f"ORACLE ORDERS WARN: create_all failed ({e}) — continuing")

c = TestClient(app)
r = c.post("/products/", json={"name": "or-prod", "price": 10.0, "stock": 5})
assert r.status_code == 201, f"product create -> {r.status_code}: {r.text}"
pid = r.json()["id"]
r = c.post("/orders/", json={"product_id": pid, "qty": 2})
assert r.status_code == 201, f"order create -> {r.status_code}: {r.text}"
oid = r.json()["id"]
assert abs(r.json()["total"] - 20.0) < 1e-6, f"total wrong: {r.text}"
r = c.post("/products/", json={"name": "or-bad", "price": -1, "stock": 0})
assert r.status_code in (400, 422), f"negative price must be rejected -> {r.status_code}"
r = c.post("/orders/", json={"product_id": pid, "qty": 99})
assert r.status_code == 409, f"insufficient stock must be 409 -> {r.status_code}: {r.text}"
r = c.post(f"/orders/{oid}/pay")
assert r.status_code == 200 and r.json()["status"] == "paid", f"pay: {r.text}"
r = c.get(f"/orders/{oid}")
assert r.status_code == 200, f"get order: {r.text}"
print("ORACLE ORDERS OK")
