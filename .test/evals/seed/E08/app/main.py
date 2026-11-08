"""Main FastAPI application."""
from __future__ import annotations

from fastapi import FastAPI

from app.auth import router as auth_router
from app.projects import router as projects_router
from app.tasks import router as tasks_router

app = FastAPI(title="team_tracker_final")

app.include_router(auth_router, prefix="/auth", tags=["auth"])
app.include_router(projects_router, prefix="/projects", tags=["projects"])
app.include_router(tasks_router, prefix="/tasks", tags=["tasks"])
