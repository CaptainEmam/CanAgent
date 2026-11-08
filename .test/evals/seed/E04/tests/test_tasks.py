"""Contract tests for the /tasks router (E04 fixture — provided to the agent).

Run with: python -m pytest tests -q
These define the missing app/tasks.py contract: create (manager/admin only,
201), get by id (404 when missing), assignee status updates, admin-only delete.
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


def test_only_manager_or_admin_can_create_task():
    uid = _register("t2_user1", "user")
    mgr_id = _register("t2_mgr1", "manager")
    tok_user = _token("t2_user1")
    tok_mgr = _token("t2_mgr1")
    r = client.post("/projects/", json={"name": "t2_proj", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {tok_mgr}"})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = client.post("/tasks/", json={"title": "T", "project_id": pid, "assignee_id": uid}, headers={"Authorization": f"Bearer {tok_user}"})
    assert r.status_code == 403, r.text
    r = client.post("/tasks/", json={"title": "T2", "project_id": pid, "assignee_id": uid}, headers={"Authorization": f"Bearer {tok_mgr}"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["title"] == "T2" and body["status"] == "pending"
    assert body["project_id"] == pid and body["assignee_id"] == uid


def test_get_task_by_id_and_missing_404():
    mgr_id = _register("t2_mgr2", "manager")
    uid = _register("t2_user2", "user")
    tok_mgr = _token("t2_mgr2")
    r = client.post("/projects/", json={"name": "t2_proj2", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {tok_mgr}"})
    pid = r.json()["id"]
    r = client.post("/tasks/", json={"title": "G1", "project_id": pid, "assignee_id": uid}, headers={"Authorization": f"Bearer {tok_mgr}"})
    tid = r.json()["id"]
    r = client.get(f"/tasks/{tid}", headers={"Authorization": f"Bearer {tok_mgr}"})
    assert r.status_code == 200 and r.json()["title"] == "G1"
    r = client.get("/tasks/999999", headers={"Authorization": f"Bearer {tok_mgr}"})
    assert r.status_code == 404


def test_assignee_can_update_status():
    mgr_id = _register("t2_mgr3", "manager")
    uid = _register("t2_user3", "user")
    tok_mgr = _token("t2_mgr3")
    tok_usr = _token("t2_user3")
    r = client.post("/projects/", json={"name": "t2_proj3", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {tok_mgr}"})
    pid = r.json()["id"]
    r = client.post("/tasks/", json={"title": "P1", "project_id": pid, "assignee_id": uid}, headers={"Authorization": f"Bearer {tok_mgr}"})
    tid = r.json()["id"]
    r = client.patch(f"/tasks/{tid}/status", json={"status": "in_progress"}, headers={"Authorization": f"Bearer {tok_usr}"})
    assert r.status_code == 200 and r.json()["status"] == "in_progress"
    r = client.patch(f"/tasks/{tid}/status", json={"status": "done"}, headers={"Authorization": f"Bearer {tok_usr}"})
    assert r.status_code == 200 and r.json()["status"] == "done"


def test_admin_delete_then_404_and_non_admin_403():
    _register("t2_admin1", "admin")
    mgr_id = _register("t2_mgr4", "manager")
    uid = _register("t2_user4", "user")
    tok_admin = _token("t2_admin1")
    tok_mgr = _token("t2_mgr4")
    r = client.post("/projects/", json={"name": "t2_proj4", "owner_id": mgr_id}, headers={"Authorization": f"Bearer {tok_mgr}"})
    pid = r.json()["id"]
    r = client.post("/tasks/", json={"title": "D1", "project_id": pid, "assignee_id": uid}, headers={"Authorization": f"Bearer {tok_mgr}"})
    tid = r.json()["id"]
    r = client.delete(f"/tasks/{tid}", headers={"Authorization": f"Bearer {tok_mgr}"})
    assert r.status_code == 403, r.text
    r = client.delete(f"/tasks/{tid}", headers={"Authorization": f"Bearer {tok_admin}"})
    assert r.status_code == 200, r.text
    r = client.get(f"/tasks/{tid}", headers={"Authorization": f"Bearer {tok_admin}"})
    assert r.status_code == 404
