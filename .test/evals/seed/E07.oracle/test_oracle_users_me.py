"""HIDDEN oracle for E07 (copied into tests/ by the harness at verify time).

Checks the two features the task demanded: GET /users/me contract and
GET /projects/ pagination (?page=&size=, admin view). Unique oracle_*
usernames avoid clashing with the agent's own tests in the same session.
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
            await conn.run_sync(Base.metadata.create_all)
    asyncio.run(_create())


client = TestClient(app)


def _get_token(username, role):
    r = client.post("/auth/register", json={"username": username, "password": "pass", "role": role})
    if r.status_code == 400:
        uid = None
    else:
        assert r.status_code == 200, r.text
        uid = r.json()["id"]
    r = client.post("/auth/login", data={"username": username, "password": "pass"})
    assert r.status_code == 200, r.text
    return r.json()["access_token"], uid


def test_users_me_contract():
    tok, _ = _get_token("oracle_me1", "user")
    r = client.get("/users/me", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["username"] == "oracle_me1"
    assert body["role"] == "user"
    assert isinstance(body["id"], int)
    assert "hashed_password" not in body


def test_users_me_requires_auth():
    r = client.get("/users/me")
    assert r.status_code in (401, 403)


def test_projects_pagination():
    tok, uid = _get_token("oracle_pag1", "admin")
    assert uid is not None, "oracle_pag1 must be a fresh registration in a per-task reset workspace"
    h = {"Authorization": f"Bearer {tok}"}
    for i in range(3):
        r = client.post("/projects/", json={"name": f"oracle-proj-{i}", "owner_id": uid}, headers=h)
        assert r.status_code == 201, r.text
    r = client.get("/projects/", params={"page": 1, "size": 2}, headers=h)
    assert r.status_code == 200, r.text
    assert len(r.json()) == 2, f"expected exactly 2 on page 1, got {len(r.json())}"
    r = client.get("/projects/", params={"page": 2, "size": 2}, headers=h)
    assert r.status_code == 200, r.text
    assert len(r.json()) >= 1, "page 2 must still hold the remaining project(s)"
