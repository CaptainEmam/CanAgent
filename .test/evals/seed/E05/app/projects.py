"""Project routes with RBAC."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.security import get_current_user
from app.database import get_session
from app.models import User, Project, RoleEnum, Task
from app.schemas import ProjectCreate, ProjectOut

router = APIRouter()

@router.post("/", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
async def create_project(
    project_in: ProjectCreate,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    if current_user.role not in (RoleEnum.admin, RoleEnum.manager):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to create projects")
    project = Project(name=project_in.name, owner_id=project_in.owner_id)
    session.add(project)
    await session.commit()
    await session.refresh(project)
    return project

@router.get("/", response_model=list[ProjectOut])
async def list_projects(
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    if current_user.role == RoleEnum.admin:
        result = await session.execute(select(Project))
        projects = result.scalars().all()
        return projects
    if current_user.role == RoleEnum.manager:
        result = await session.execute(select(Project).where(Project.owner_id == current_user.id))
        projects = result.scalars().all()
        return projects
    # user role
    # projects where user is owner or assigned to a task
    from app.models import Task
    result = await session.execute(
        select(Project).where(
            (Project.owner_id == current_user.id)
            | (Project.id.in_(
                select(Task.project_id).where(Task.assignee_id == current_user.id)
            ))
        )
    )
    projects = result.scalars().all()
    return projects
