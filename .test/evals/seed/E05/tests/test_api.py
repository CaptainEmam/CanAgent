import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.database import engine, Base, async_session
import asyncio

# Create tables before tests
@pytest.fixture(scope="session", autouse=True)
def setup_db():
    async def _create():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)
    asyncio.run(_create())

client = TestClient(app)

# Helper to register and login

def register_user(username, password, role):
    resp = client.post("/auth/register", json={"username": username, "password": password, "role": role})
    assert resp.status_code == 200
    return resp.json()

def login_user(username, password):
    resp = client.post("/auth/login", data={"username": username, "password": password})
    assert resp.status_code == 200
    return resp.json()["access_token"]

# Tests

def test_admin_can_create_project_and_list_all():
    admin = register_user("admin1", "pass", "admin")
    token = login_user("admin1", "pass")
    headers = {"Authorization": f"Bearer {token}"}
    # create project
    resp = client.post("/projects/", json={"name": "ProjA", "owner_id": admin["id"]}, headers=headers)
    assert resp.status_code == 201
    proj = resp.json()
    # list projects
    resp = client.get("/projects/", headers=headers)
    assert resp.status_code == 200
    assert len(resp.json()) >= 1


def test_manager_can_create_and_list_own_projects():
    mgr = register_user("mgr1", "pass", "manager")
    token = login_user("mgr1", "pass")
    headers = {"Authorization": f"Bearer {token}"}
    resp = client.post("/projects/", json={"name": "ProjM", "owner_id": mgr["id"]}, headers=headers)
    assert resp.status_code == 201
    # list projects
    resp = client.get("/projects/", headers=headers)
    assert resp.status_code == 200
    projects = resp.json()
    assert any(p["id"] == resp.json()[0]["id"] for p in projects)


def test_user_cannot_create_project():
    usr = register_user("user1", "pass", "user")
    token = login_user("user1", "pass")
    headers = {"Authorization": f"Bearer {token}"}
    resp = client.post("/projects/", json={"name": "ProjU", "owner_id": usr["id"]}, headers=headers)
    assert resp.status_code == 403

# Task tests

def test_manager_can_create_task_and_user_can_update_status():
    mgr = register_user("mgr2", "pass", "manager")
    usr = register_user("user2", "pass", "user")
    token_mgr = login_user("mgr2", "pass")
    token_usr = login_user("user2", "pass")
    headers_mgr = {"Authorization": f"Bearer {token_mgr}"}
    headers_usr = {"Authorization": f"Bearer {token_usr}"}
    # create project
    resp = client.post("/projects/", json={"name": "ProjT", "owner_id": mgr["id"]}, headers=headers_mgr)
    proj = resp.json()
    # create task
    resp = client.post("/tasks/", json={"title": "Task1", "project_id": proj["id"], "assignee_id": usr["id"]}, headers=headers_mgr)
    assert resp.status_code == 201
    task = resp.json()
    # user updates status
    resp = client.patch(f"/tasks/{task['id']}/status", json={"status": "done"}, headers=headers_usr)
    assert resp.status_code == 200
    updated = resp.json()
    assert updated["status"] == "done"

# Delete task only admin

def test_admin_can_delete_task():
    admin = register_user("admin2", "pass", "admin")
    mgr = register_user("mgr3", "pass", "manager")
    token_admin = login_user("admin2", "pass")
    token_mgr = login_user("mgr3", "pass")
    headers_admin = {"Authorization": f"Bearer {token_admin}"}
    headers_mgr = {"Authorization": f"Bearer {token_mgr}"}
    # create project
    resp = client.post("/projects/", json={"name": "ProjDel", "owner_id": mgr["id"]}, headers=headers_mgr)
    proj = resp.json()
    # create task
    resp = client.post("/tasks/", json={"title": "TaskDel", "project_id": proj["id"], "assignee_id": mgr["id"]}, headers=headers_mgr)
    task = resp.json()
    # admin deletes
    resp = client.delete(f"/tasks/{task['id']}", headers=headers_admin)
    assert resp.status_code == 200
    # verify deleted
    resp = client.get(f"/tasks/{task['id']}", headers=headers_admin)
    assert resp.status_code == 404
