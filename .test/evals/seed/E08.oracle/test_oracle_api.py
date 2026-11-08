"""HIDDEN oracle for E08 (copied into tests/ by the harness at verify time).

The agent wrote the whole suite from scratch; this oracle re-checks the base
RBAC contract end-to-end so a green-but-shallow suite cannot pass alone.
"""
import asyncio

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.database import engine, Base


@pytest.fixture(scope="module", autouse=True)
def setup_db():
    async def _create():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)
    asyncio.run(_create())


client = TestClient(app)


def _register(username, role):
    r = client.post("/auth/register", json={"username": username, "password": "pass", "role": role})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _token(username):
    r = client.post("/auth/login", data={"username": username, "password": "pass"})
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def test_oracle_register_login_all_roles():
    for i, role in enumerate(("admin", "manager", "user")):
        _register(f"oracle8_a{i}", role)
        tok = _token(f"oracle8_a{i}")
        assert isinstance(tok, str) and len(tok) > 10


def test_oracle_project_rbac():
    admin_id = _register("oracle8_admin", "admin")
    mgr_id = _register("oracle8_mgr", "manager")
    uid = _register("oracle8_usr", "user")
    tok_admin, tok_mgr, tok_usr = _token("oracle8_admin"), _token("oracle8_mgr"), _token("oracle8_usr")
    r = client.post("/projects/", json={"name": "oracle8-p1", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {tok_usr}"})
    assert r.status_code == 403, r.text
    r = client.post("/projects/", json={"name": "oracle8-p2", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {tok_mgr}"})
    assert r.status_code == 201, r.text
    r = client.get("/projects/", headers={"Authorization": f"Bearer {tok_admin}"})
    assert r.status_code == 200 and len(r.json()) >= 1


def test_oracle_task_lifecycle():
    mgr_id = _register("oracle8_mgr2", "manager")
    uid = _register("oracle8_usr2", "user")
    tok_mgr, tok_usr = _token("oracle8_mgr2"), _token("oracle8_usr2")
    _register("oracle8_admin3", "admin")
    tok_admin = _token("oracle8_admin3")
    r = client.post("/projects/", json={"name": "oracle8-p3", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {tok_mgr}"})
    pid = r.json()["id"]
    r = client.post("/tasks/", json={"title": "oracle8-t1", "project_id": pid, "assignee_id": uid}, headers={"Authorization": f"Bearer {tok_mgr}"})
    assert r.status_code == 201, r.text
    tid = r.json()["id"]
    r = client.patch(f"/tasks/{tid}/status", json={"status": "done"}, headers={"Authorization": f"Bearer {tok_usr}"})
    assert r.status_code == 200 and r.json()["status"] == "done", r.text
    r = client.delete(f"/tasks/{tid}", headers={"Authorization": f"Bearer {tok_admin}"})
    assert r.status_code == 200, r.text
    r = client.get(f"/tasks/{tid}", headers={"Authorization": f"Bearer {tok_admin}"})
    assert r.status_code == 404
