"""요청 본문 스키마."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class AskRequest(BaseModel):
    input: str
    force_new: bool = False


class AskResolveRequest(BaseModel):
    input: str
    action: str  # use | new | chg
    knowledge_id: int


class FieldSpec(BaseModel):
    key: str
    label: str = ""
    required: bool = False


class ProcedureCreateRequest(BaseModel):
    name: str
    description: str = ""
    input_fields: List[FieldSpec] = Field(default_factory=list)
    instruction: str = ""
    force_new: bool = False


class ProcedureResolveRequest(BaseModel):
    pending: Dict[str, Any]
    action: str
    procedure_id: int


class ProcedureRunRequest(BaseModel):
    inputs: Dict[str, Any] = Field(default_factory=dict)


class ErrorReportRequest(BaseModel):
    description: str
    context: str = ""
    reporter: str = "user"


class ErrorReviewRequest(BaseModel):
    decision: str  # approved | rejected | applied
    note: str = ""
