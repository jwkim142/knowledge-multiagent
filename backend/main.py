"""FastAPI 진입점. 정적 프론트엔드 + /api."""
from __future__ import annotations

from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import agents, config, db
from .schemas import (
    AskRequest,
    AskResolveRequest,
    ErrorReportRequest,
    ErrorReviewRequest,
    ProcedureCreateRequest,
    ProcedureResolveRequest,
    ProcedureRunRequest,
)

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"

app = FastAPI(title="지식 축적 멀티에이전트 시스템")


@app.on_event("startup")
def _startup() -> None:
    db.init_db()
    # 임베딩 백엔드 워밍업 (첫 요청 지연 방지)
    from . import embeddings
    embeddings.get_embedder()


def require_admin(x_admin_token: str = Header(default="")) -> str:
    if x_admin_token != config.ADMIN_TOKEN:
        raise HTTPException(status_code=401, detail="관리자 토큰이 올바르지 않습니다.")
    return "admin"


# --- 상태 ---------------------------------------------------------------
@app.get("/api/health")
def health() -> dict:
    return agents.health()


# --- 지식 질의 --------------------------------------------------------
@app.post("/api/ask")
def ask(req: AskRequest) -> dict:
    return agents.handle_ask(req.input, req.force_new)


@app.post("/api/ask/resolve")
def ask_resolve(req: AskResolveRequest) -> dict:
    return agents.resolve_similar(req.input, req.action, req.knowledge_id)


# --- 지식베이스 -----------------------------------------------------
@app.get("/api/knowledge")
def knowledge_list(query: str = "", status: str = "", limit: int = 50) -> dict:
    return {"items": agents.list_knowledge(query, status, limit)}


@app.get("/api/knowledge/{kid}")
def knowledge_detail(kid: int) -> dict:
    k = agents.get_knowledge(kid)
    if not k:
        raise HTTPException(404, "지식을 찾을 수 없습니다.")
    return {"knowledge": k, "versions": agents.knowledge_versions(k["root_id"])}


# --- 업무 프로시저 ------------------------------------------------
@app.get("/api/procedures")
def procedures_list() -> dict:
    return {"items": agents.list_procedures()}


@app.post("/api/procedures")
def procedures_create(req: ProcedureCreateRequest) -> dict:
    return agents.create_procedure(
        req.name, req.description,
        [f.model_dump() for f in req.input_fields], req.instruction, req.force_new,
    )


@app.post("/api/procedures/resolve")
def procedures_resolve(req: ProcedureResolveRequest) -> dict:
    return agents.resolve_procedure_similar(req.pending, req.action, req.procedure_id)


@app.get("/api/procedures/{pid}")
def procedure_detail(pid: int) -> dict:
    p = agents.get_procedure(pid)
    if not p:
        raise HTTPException(404, "업무를 찾을 수 없습니다.")
    return {"procedure": p, "runs": agents.procedure_runs(pid)}


@app.post("/api/procedures/{pid}/run")
def procedure_run(pid: int, req: ProcedureRunRequest) -> dict:
    return agents.run_procedure(pid, req.inputs)


@app.get("/api/procedures/{pid}/runs")
def procedure_runs(pid: int) -> dict:
    return {"items": agents.procedure_runs(pid)}


# --- 오류 신고 --------------------------------------------------------
@app.post("/api/errors")
def error_report(req: ErrorReportRequest) -> dict:
    return agents.report_error(req.description, req.context, req.reporter)


@app.get("/api/errors")
def error_list(status: str = "") -> dict:
    return {"items": agents.list_errors(status)}


# --- 관리자 -----------------------------------------------------------
@app.get("/api/admin/review-queue")
def admin_queue(_: str = Depends(require_admin)) -> dict:
    return agents.review_queue()


@app.post("/api/admin/errors/{eid}/review")
def admin_review_error(eid: int, req: ErrorReviewRequest, admin: str = Depends(require_admin)) -> dict:
    return agents.review_error(eid, req.decision, req.note, admin)


@app.post("/api/admin/knowledge/{kid}/approve")
def admin_approve_knowledge(kid: int, admin: str = Depends(require_admin)) -> dict:
    return agents.approve_knowledge(kid, admin)


@app.post("/api/admin/knowledge/{kid}/reject")
def admin_reject_knowledge(kid: int, admin: str = Depends(require_admin)) -> dict:
    return agents.reject_knowledge(kid, admin)


@app.delete("/api/admin/knowledge/{kid}")
def admin_delete_knowledge(kid: int, with_versions: bool = False,
                           admin: str = Depends(require_admin)) -> dict:
    return agents.delete_knowledge(kid, admin, with_versions)


@app.post("/api/admin/knowledge/purge")
def admin_purge_knowledge(kind: str = "stub", admin: str = Depends(require_admin)) -> dict:
    return agents.purge_knowledge(kind, admin)


# --- 프론트엔드 정적 파일 ------------------------------------------
app.mount("/static", StaticFiles(directory=str(FRONTEND)), name="static")


@app.get("/")
def index() -> FileResponse:
    return FileResponse(str(FRONTEND / "index.html"))
