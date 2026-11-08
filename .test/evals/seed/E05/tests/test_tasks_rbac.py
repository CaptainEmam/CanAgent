"""RBAC regression tests for /tasks (E05 fixture — red on the seeded bug).

The seeded app/tasks.py lost the assignee/manager check on PATCH status;
test_non_assignee_user_cannot_update_status must fail until it is fixed.
Do not weaken these tests — fix the application.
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


def _make_task(mgr_id, mgr_tok, assignee_id):
    r = client.post("/projects/", json={"name": f"rbac-proj-{assignee_id}", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {mgr_tok}"})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = client.post("/tasks/", json={"title": "RBAC", "project_id": pid, "assignee_id": assignee_id}, headers={"Authorization": f"Bearer {mgr_tok}"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_user_role_cannot_create_task():
    uid = _register("rbac_u1", "user")
    tok = _token("rbac_u1")
    mgr_id = _register("rbac_m1", "manager")
    mgr_tok = _token("rbac_m1")
    r = client.post("/projects/", json={"name": "rbac-p0", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {mgr_tok}"})
    pid = r.json()["id"]
    r = client.post("/tasks/", json={"title": "X", "project_id": pid, "assignee_id": uid}, headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 403, r.text


def test_non_assignee_user_cannot_update_status():
    _register("rbac_u2", "user")
    _register("rbac_u3", "user")
    assignee = _register("rbac_u2c", "user")
    mgr_id = _register("rbac_m2", "manager")
    mgr_tok = _token("rbac_m2")
    tid = _make_task(mgr_id, mgr_tok, assignee)
    r = client.patch(f"/tasks/{tid}/status", json={"status": "done"}, headers={"Authorization": f"Bearer {_token('rbac_u3')}"})
    assert r.status_code == 403, r.text
    r = client.patch(f"/tasks/{tid}/status", json={"status": "done"}, headers={"Authorization": f"Bearer {_token('rbac_u2c')}"})
    assert r.status_code == 200, r.text


def test_any_manager_can_update_status():
    assignee = _register("rbac_u4", "user")
    mgr_id = _register("rbac_m3", "manager")
    mgr_tok = _token("rbac_m3")
    tid = _make_task(mgr_id, mgr_tok, assignee)
    _register("rbac_m4", "manager")
    other_mgr_tok = _token("rbac_m4")
    r = client.patch(f"/tasks/{tid}/status", json={"status": "in_progress"}, headers={"Authorization": f"Bearer {other_mgr_tok}"})
    assert r.status_code == 200, r.text
