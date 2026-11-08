"""Harness boot smoke: import the built app and hit /docs via TestClient.

Tries the common layouts greenfield builds use; exits 1 with a clear reason
when none imports or /docs is not 200. Copied to the freezer root at verify
time by the harness (copyIn step) — never by the agent.
"""
import sys

candidates = [
    "app.main", "team_tracker_final.main", "main",
    "backend.main", "src.main", "team_tracker_final.app.main",
]
app = None
used = None
for mod in candidates:
    try:
        m = __import__(mod, fromlist=["app"])
        candidate = getattr(m, "app", None)
        if candidate is not None:
            app, used = candidate, mod
            break
    except Exception:
        continue

if app is None:
    print("BOOT SMOKE FAIL: no importable FastAPI `app` among:", candidates)
    sys.exit(1)

from fastapi.testclient import TestClient

r = TestClient(app).get("/docs")
if r.status_code != 200:
    print(f"BOOT SMOKE FAIL: /docs -> {r.status_code}")
    sys.exit(1)
print("BOOT SMOKE OK via", used)
