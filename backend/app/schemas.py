from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

ReportStatus = Literal["new", "in_review", "waiting", "resolved"]
Disposition = Literal["suspicious", "benign", "needs_context"]


class ReportUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: ReportStatus | None = None
    disposition: Disposition | None = None
    assignee: str | None = Field(default=None, max_length=120)


class NoteCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


class CaseMessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


class NoteView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    created_at: datetime
    author: str
    body: str
    visibility: str


class ActivityView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    created_at: datetime
    actor: str
    action: str


class StatusView(BaseModel):
    case_id: str
    status: ReportStatus
    disposition: Disposition | None
    updated_at: datetime
