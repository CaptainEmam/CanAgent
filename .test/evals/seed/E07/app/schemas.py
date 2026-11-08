"""Pydantic schemas for request/response models."""
from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field
from typing import Optional

class UserCreate(BaseModel):
    username: str
    password: str
    role: str

class UserOut(BaseModel):
    id: int
    username: str
    role: str

    model_config = ConfigDict(from_attributes=True)

class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"

class ProjectCreate(BaseModel):
    name: str
    owner_id: int

class ProjectOut(BaseModel):
    id: int
    name: str
    owner_id: int

    model_config = ConfigDict(from_attributes=True)

class TaskCreate(BaseModel):
    title: str
    project_id: int
    assignee_id: int

class TaskOut(BaseModel):
    id: int
    title: str
    status: str
    project_id: int
    assignee_id: int

    model_config = ConfigDict(from_attributes=True)
