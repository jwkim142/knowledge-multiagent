"""멀티 에이전트 오케스트레이션.

에이전트 역할:
  - Orchestrator : 의도 분류 + 분기 (handle_ask)
  - Retrieval    : 임베딩 기반 유사 지식 검색 (_search_knowledge)
  - Collection   : 지식이 없을 때 수집 (llm.synthesize)
  - KnowledgeWriter : 중복/버전 관리하며 저장 (_write_knowledge / resolve_similar)
  - TaskAgent    : 업무 프로시저 실행 (run_procedure)
  - ErrorReview  : 오류 신고 진단 + 관리자 승인 흐름 (report_error / review_error)
"""
from __future__ import annotations

import json
from typing import List, Optional

import numpy as np

from . import config, db, embeddings
from .db import audit, now, tx
from .llm import llm
from .similarity import classify, rank


# --------------------------------------------------------------------------
# 공통 헬퍼
# --------------------------------------------------------------------------
def _embed_one(text: str) -> np.ndarray:
    return embeddings.get_embedder().encode([text])[0]


def _load_corpus(table: str, emb_table: str, where: str = "status='active'") -> List[dict]:
    conn = db.get_conn()
    rows = conn.execute(f"SELECT * FROM {table} WHERE {where}").fetchall()
    emap = {r["knowledge_id" if table == "knowledge" else "procedure_id"]: r
            for r in conn.execute(f"SELECT * FROM {emb_table}").fetchall()}
    out = []
    for r in rows:
        e = emap.get(r["id"])
        if not e:
            continue
        out.append({**dict(r), "_vec": embeddings.from_blob(e["vec"], e["dim"])})
    return out


def _store_embedding(emb_table: str, id_col: str, row_id: int, text: str) -> None:
    emb = embeddings.get_embedder()
    vec = emb.encode([text])[0]
    with tx() as conn:
        conn.execute(
            f"INSERT INTO {emb_table}({id_col}, dim, backend, vec) VALUES (?,?,?,?) "
            f"ON CONFLICT({id_col}) DO UPDATE SET dim=excluded.dim, backend=excluded.backend, vec=excluded.vec",
            (row_id, emb.dim, emb.name, embeddings.to_blob(vec)),
        )


def _log_query(user_input: str, intent: str, action: str,
               knowledge_id: Optional[int], similarity: Optional[float]) -> None:
    with tx() as conn:
        conn.execute(
            "INSERT INTO query_log(user_input, intent, action, knowledge_id, similarity, created_at) "
            "VALUES (?,?,?,?,?,?)",
            (user_input, intent, action, knowledge_id, similarity, now()),
        )


def _knowledge_dict(row: dict) -> dict:
    d = dict(row)
    if isinstance(d.get("tags"), str):
        d["tags"] = [t for t in d["tags"].split(",") if t]
    return d


def get_knowledge(kid: int) -> Optional[dict]:
    row = db.get_conn().execute("SELECT * FROM knowledge WHERE id=?", (kid,)).fetchone()
    return _knowledge_dict(dict(row)) if row else None


def knowledge_versions(root_id: int) -> List[dict]:
    rows = db.get_conn().execute(
        "SELECT id, version, status, confidence, source, created_by, created_at "
        "FROM knowledge WHERE root_id=? ORDER BY version", (root_id,)).fetchall()
    return [dict(r) for r in rows]


# --------------------------------------------------------------------------
# Retrieval
# --------------------------------------------------------------------------
def _search_knowledge(text: str, top_k: int = 5, include_review: bool = True):
    # 검토 대기(needs_review) 항목도 검색 대상에 포함해야 중복 수집을 막을 수 있다.
    where = "status IN ('active','needs_review')" if include_review else "status='active'"
    corpus = _load_corpus("knowledge", "knowledge_emb", where)
    if not corpus:
        return [], "none"
    qv = _embed_one(text)
    matches = rank(text, qv, corpus, top_k=top_k)
    return matches, classify(matches)


# --------------------------------------------------------------------------
# KnowledgeWriter
# --------------------------------------------------------------------------
def _write_knowledge(question: str, data: dict, *, created_by: str = "system",
                     version: int = 1, root_id: Optional[int] = None,
                     supersedes_id: Optional[int] = None) -> int:
    status = "active" if (data.get("source") != "stub" and data.get("confidence", 0) >= 0.4) else "needs_review"
    ts = now()
    tags = ",".join(data.get("tags") or [])
    with tx() as conn:
        cur = conn.execute(
            "INSERT INTO knowledge(topic, question, content, summary, tags, source, status, "
            "confidence, version, root_id, supersedes_id, created_by, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (question[:200], question, data["content"], data.get("summary", ""), tags,
             data.get("source", "llm"), status, data.get("confidence", 0.6),
             version, root_id, supersedes_id, created_by, ts, ts),
        )
        kid = cur.lastrowid
        if root_id is None:
            conn.execute("UPDATE knowledge SET root_id=? WHERE id=?", (kid, kid))
    _store_embedding("knowledge_emb", "knowledge_id", kid, f"{question}\n{data.get('summary','')}")
    audit("knowledge", kid, "create", f"v{version} status={status} src={data.get('source')}", created_by)
    return kid


def _collect(question: str) -> dict:
    matches, _ = _search_knowledge(question, top_k=3)
    context = [f"{m.row.get('question','')} => {m.row.get('summary','')}" for m in matches]
    return llm.synthesize(question, context)


# --------------------------------------------------------------------------
# Orchestrator
# --------------------------------------------------------------------------
def handle_ask(user_input: str, force_new: bool = False) -> dict:
    user_input = (user_input or "").strip()
    if not user_input:
        return {"mode": "error", "message": "입력이 비어 있습니다."}

    intent = llm.classify_intent(user_input)
    matches, verdict = _search_knowledge(user_input, top_k=5)
    best_sim = matches[0].score if matches else None

    if intent == "error":
        _log_query(user_input, intent, "redirect_error", None, best_sim)
        return {
            "mode": "redirect",
            "intent": intent,
            "message": "오류 신고로 보입니다. '오류 신고' 탭에서 접수하면 진단 후 관리자 검토 대기로 등록됩니다.",
            "candidates": [m.to_dict() for m in matches[:3]],
        }

    if not force_new and verdict == "duplicate":
        top = matches[0]
        _log_query(user_input, intent, "answer_from_kb", top.id, best_sim)
        k = get_knowledge(top.id)
        return {
            "mode": "answer", "source": "knowledge_base", "similarity": round(top.score, 4),
            "knowledge": k, "versions": knowledge_versions(k["root_id"]),
            "alternatives": [m.to_dict() for m in matches[1:4]],
            "can_refine": True,
        }

    if not force_new and verdict == "similar":
        _log_query(user_input, intent, "similar_prompt", matches[0].id, best_sim)
        return {
            "mode": "similar",
            "message": "유사한 지식이 이미 있습니다. 어떻게 할까요?",
            "pending_input": user_input,
            "candidates": [m.to_dict() for m in matches[:5]],
            "actions": ["use", "new", "chg"],
        }

    # 수집 → 저장
    data = _collect(user_input)
    kid = _write_knowledge(user_input, data)
    _log_query(user_input, intent, "collected_new", kid, best_sim)
    k = get_knowledge(kid)
    return {
        "mode": "answer", "source": "collected", "similarity": best_sim,
        "knowledge": k, "versions": knowledge_versions(k["root_id"]),
        "note": "새 지식으로 수집·저장되었습니다."
                + ("" if k["status"] == "active" else " (신뢰도 낮음 → 관리자 검토 대기)"),
    }


def resolve_similar(user_input: str, action: str, knowledge_id: int) -> dict:
    user_input = (user_input or "").strip()
    base = get_knowledge(knowledge_id)
    if not base:
        return {"mode": "error", "message": "대상 지식을 찾을 수 없습니다."}

    if action == "use":
        _log_query(user_input, "question", "use_existing", knowledge_id, None)
        return {"mode": "answer", "source": "knowledge_base", "knowledge": base,
                "versions": knowledge_versions(base["root_id"]), "note": "기존 지식을 사용했습니다."}

    if action == "new":
        data = _collect(user_input)
        kid = _write_knowledge(user_input, data)
        _log_query(user_input, "question", "new_after_similar", kid, None)
        k = get_knowledge(kid)
        return {"mode": "answer", "source": "collected", "knowledge": k,
                "versions": knowledge_versions(k["root_id"]),
                "note": "유사 항목과 별개로 새 지식을 만들었습니다."}

    if action == "chg":
        data = _collect(user_input)
        new_id = _write_knowledge(
            user_input, data, created_by="system",
            version=base["version"] + 1, root_id=base["root_id"], supersedes_id=base["id"],
        )
        with tx() as conn:
            conn.execute("UPDATE knowledge SET status='archived', updated_at=? WHERE id=?",
                         (now(), base["id"]))
        audit("knowledge", base["id"], "archived", f"replaced by #{new_id}", "system")
        _log_query(user_input, "question", "chg", new_id, None)
        k = get_knowledge(new_id)
        return {"mode": "answer", "source": "collected", "knowledge": k,
                "versions": knowledge_versions(k["root_id"]),
                "note": f"기존 지식 #{base['id']} 을 v{k['version']} 으로 변경했습니다. (이전 버전 보관됨)"}

    return {"mode": "error", "message": f"알 수 없는 action: {action}"}


# --------------------------------------------------------------------------
# 지식베이스 조회
# --------------------------------------------------------------------------
def list_knowledge(query: str = "", status: str = "", limit: int = 50) -> List[dict]:
    if query.strip():
        matches, _ = _search_knowledge(query, top_k=limit, include_review=True)
        rows = [{**m.row, "score": round(m.score, 4)} for m in matches]
        if status:
            rows = [r for r in rows if r.get("status") == status]
        return [_knowledge_dict(r) for r in rows]
    conn = db.get_conn()
    if status:
        rows = conn.execute("SELECT * FROM knowledge WHERE status=? ORDER BY updated_at DESC LIMIT ?",
                            (status, limit)).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM knowledge WHERE status IN ('active','needs_review') "
            "ORDER BY updated_at DESC LIMIT ?", (limit,)).fetchall()
    return [_knowledge_dict(dict(r)) for r in rows]


# --------------------------------------------------------------------------
# 업무 프로시저 (TaskAgent)
# --------------------------------------------------------------------------
def _proc_dict(row: dict) -> dict:
    d = dict(row)
    try:
        d["input_fields"] = json.loads(d["input_fields"])
    except Exception:
        d["input_fields"] = []
    return d


def get_procedure(pid: int) -> Optional[dict]:
    row = db.get_conn().execute("SELECT * FROM procedure WHERE id=?", (pid,)).fetchone()
    return _proc_dict(dict(row)) if row else None


def list_procedures() -> List[dict]:
    rows = db.get_conn().execute(
        "SELECT * FROM procedure WHERE status='active' ORDER BY updated_at DESC").fetchall()
    return [_proc_dict(dict(r)) for r in rows]


def _write_procedure(name: str, description: str, input_fields: list, instruction: str, *,
                     version: int = 1, root_id: Optional[int] = None,
                     supersedes_id: Optional[int] = None) -> int:
    ts = now()
    with tx() as conn:
        cur = conn.execute(
            "INSERT INTO procedure(name, description, input_fields, instruction, status, version, "
            "root_id, supersedes_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (name, description, json.dumps(input_fields, ensure_ascii=False), instruction,
             "active", version, root_id, supersedes_id, ts, ts),
        )
        pid = cur.lastrowid
        if root_id is None:
            conn.execute("UPDATE procedure SET root_id=? WHERE id=?", (pid, pid))
    _store_embedding("procedure_emb", "procedure_id", pid, f"{name}\n{description}")
    audit("procedure", pid, "create", f"v{version}", "system")
    return pid


def create_procedure(name: str, description: str, input_fields: list, instruction: str,
                     force_new: bool = False) -> dict:
    name = (name or "").strip()
    if not name:
        return {"mode": "error", "message": "업무명을 입력하세요."}
    corpus = _load_corpus("procedure", "procedure_emb")
    verdict = "none"
    matches = []
    if corpus:
        qv = _embed_one(f"{name}\n{description}")
        matches = rank(name, qv, corpus, top_k=5)
        verdict = classify(matches)
    if not force_new and verdict in ("duplicate", "similar"):
        return {
            "mode": "similar",
            "message": "유사한 업무가 이미 있습니다. 기존 사용 / 새로 만들기(new) / 변경(chg) 중 선택하세요.",
            "pending": {"name": name, "description": description,
                        "input_fields": input_fields, "instruction": instruction},
            "candidates": [m.to_dict() for m in matches],
            "actions": ["use", "new", "chg"],
        }
    pid = _write_procedure(name, description, input_fields, instruction)
    return {"mode": "created", "procedure": get_procedure(pid)}


def resolve_procedure_similar(pending: dict, action: str, procedure_id: int) -> dict:
    base = get_procedure(procedure_id)
    if action == "use":
        if not base:
            return {"mode": "error", "message": "대상 업무를 찾을 수 없습니다."}
        return {"mode": "created", "procedure": base, "note": "기존 업무를 사용합니다."}
    if action == "new":
        pid = _write_procedure(pending["name"], pending.get("description", ""),
                               pending.get("input_fields", []), pending.get("instruction", ""))
        return {"mode": "created", "procedure": get_procedure(pid), "note": "새 업무를 만들었습니다."}
    if action == "chg":
        if not base:
            return {"mode": "error", "message": "대상 업무를 찾을 수 없습니다."}
        pid = _write_procedure(pending["name"], pending.get("description", ""),
                               pending.get("input_fields", []), pending.get("instruction", ""),
                               version=base["version"] + 1, root_id=base["root_id"],
                               supersedes_id=base["id"])
        with tx() as conn:
            conn.execute("UPDATE procedure SET status='archived', updated_at=? WHERE id=?",
                         (now(), base["id"]))
        audit("procedure", base["id"], "archived", f"replaced by #{pid}", "system")
        return {"mode": "created", "procedure": get_procedure(pid),
                "note": f"업무 #{base['id']} 를 v{base['version']+1} 로 변경했습니다."}
    return {"mode": "error", "message": f"알 수 없는 action: {action}"}


def run_procedure(pid: int, inputs: dict) -> dict:
    proc = get_procedure(pid)
    if not proc:
        return {"mode": "error", "message": "업무를 찾을 수 없습니다."}
    missing = [f["key"] for f in proc["input_fields"]
              if f.get("required") and not str(inputs.get(f["key"], "")).strip()]
    if missing:
        return {"mode": "error", "message": f"필수 입력 누락: {', '.join(missing)}"}

    kb_query = proc["name"] + " " + " ".join(str(v) for v in inputs.values())
    matches, _ = _search_knowledge(kb_query, top_k=3)
    kb_context = "\n\n".join(f"[{m.row.get('topic','')}]\n{get_knowledge(m.id)['content'][:800]}"
                             for m in matches)
    output = llm.run_procedure(proc["name"], proc.get("instruction", ""),
                               proc["input_fields"], inputs, kb_context)
    with tx() as conn:
        cur = conn.execute(
            "INSERT INTO procedure_run(procedure_id, inputs, output, created_at) VALUES (?,?,?,?)",
            (pid, json.dumps(inputs, ensure_ascii=False), output, now()),
        )
        rid = cur.lastrowid
    audit("procedure_run", rid, "run", f"procedure={pid}", "user")
    return {"mode": "done", "run_id": rid, "output": output,
            "used_knowledge": [m.to_dict() for m in matches]}


def procedure_runs(pid: int, limit: int = 20) -> List[dict]:
    rows = db.get_conn().execute(
        "SELECT * FROM procedure_run WHERE procedure_id=? ORDER BY created_at DESC LIMIT ?",
        (pid, limit)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["inputs"] = json.loads(d["inputs"])
        except Exception:
            pass
        out.append(d)
    return out


# --------------------------------------------------------------------------
# 오류 신고 + 관리자 승인
# --------------------------------------------------------------------------
def _system_context() -> str:
    conn = db.get_conn()
    counts = {}
    for t in ("knowledge", "procedure", "error_report", "query_log"):
        counts[t] = conn.execute(f"SELECT COUNT(*) c FROM {t}").fetchone()["c"]
    recent = conn.execute(
        "SELECT user_input, intent, action, similarity, created_at FROM query_log "
        "ORDER BY id DESC LIMIT 8").fetchall()
    emb = embeddings.get_embedder()
    lines = [f"임베딩 백엔드: {emb.name} (dim={emb.dim}, kind={emb.kind})",
             f"LLM: {'가동' if llm.available else '스텁(비가동)'} model={llm.model}",
             f"레코드 수: {counts}",
             "최근 질의:"]
    for r in recent:
        lines.append(f"  - [{r['intent']}/{r['action']}] {r['user_input'][:60]} (sim={r['similarity']})")
    return "\n".join(lines)


def report_error(description: str, context: str = "", reporter: str = "user") -> dict:
    description = (description or "").strip()
    if not description:
        return {"mode": "error", "message": "오류 내용을 입력하세요."}
    full_ctx = (context.strip() + "\n\n" if context else "") + _system_context()
    diag = llm.diagnose_error(description, full_ctx)
    ts = now()
    with tx() as conn:
        cur = conn.execute(
            "INSERT INTO error_report(reporter, description, context, diagnosis, suggested_fix, "
            "likely_area, severity, status, created_at) VALUES (?,?,?,?,?,?,?,'pending',?)",
            (reporter, description, full_ctx, diag["diagnosis"], diag["suggested_fix"],
             diag["likely_area"], diag["severity"], ts),
        )
        eid = cur.lastrowid
    audit("error_report", eid, "create", f"severity={diag['severity']} area={diag['likely_area']}", reporter)
    return {"mode": "reported", "report": get_error(eid)}


def get_error(eid: int) -> Optional[dict]:
    row = db.get_conn().execute("SELECT * FROM error_report WHERE id=?", (eid,)).fetchone()
    return dict(row) if row else None


def list_errors(status: str = "") -> List[dict]:
    conn = db.get_conn()
    if status:
        rows = conn.execute("SELECT * FROM error_report WHERE status=? ORDER BY id DESC", (status,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM error_report ORDER BY id DESC").fetchall()
    return [dict(r) for r in rows]


def review_error(eid: int, decision: str, note: str, admin: str = "admin") -> dict:
    if decision not in ("approved", "rejected", "applied"):
        return {"mode": "error", "message": "decision 은 approved|rejected|applied 중 하나여야 합니다."}
    if not get_error(eid):
        return {"mode": "error", "message": "리포트를 찾을 수 없습니다."}
    with tx() as conn:
        conn.execute(
            "UPDATE error_report SET status=?, admin_note=?, reviewed_by=?, reviewed_at=? WHERE id=?",
            (decision, note, admin, now(), eid),
        )
    audit("error_report", eid, f"review:{decision}", note, admin)
    return {"mode": "reviewed", "report": get_error(eid)}


# --------------------------------------------------------------------------
# 관리자 — 지식 검토 큐
# --------------------------------------------------------------------------
def review_queue() -> dict:
    return {
        "knowledge": list_knowledge(status="needs_review", limit=100),
        "errors_pending": list_errors(status="pending"),
    }


def approve_knowledge(kid: int, admin: str = "admin") -> dict:
    if not get_knowledge(kid):
        return {"mode": "error", "message": "지식을 찾을 수 없습니다."}
    with tx() as conn:
        conn.execute("UPDATE knowledge SET status='active', updated_at=? WHERE id=?", (now(), kid))
    audit("knowledge", kid, "approve", "", admin)
    return {"mode": "ok", "knowledge": get_knowledge(kid)}


def reject_knowledge(kid: int, admin: str = "admin") -> dict:
    if not get_knowledge(kid):
        return {"mode": "error", "message": "지식을 찾을 수 없습니다."}
    with tx() as conn:
        conn.execute("UPDATE knowledge SET status='rejected', updated_at=? WHERE id=?", (now(), kid))
    audit("knowledge", kid, "reject", "", admin)
    return {"mode": "ok", "knowledge": get_knowledge(kid)}


def delete_knowledge(kid: int, admin: str = "admin", with_versions: bool = False) -> dict:
    """지식 영구 삭제 (임베딩 포함). with_versions=True 면 같은 root 의 전체 버전 삭제."""
    k = get_knowledge(kid)
    if not k:
        return {"mode": "error", "message": "지식을 찾을 수 없습니다."}
    with tx() as conn:
        if with_versions:
            ids = [r["id"] for r in conn.execute(
                "SELECT id FROM knowledge WHERE root_id=?", (k["root_id"],)).fetchall()]
        else:
            ids = [kid]
        qmarks = ",".join("?" * len(ids))
        conn.execute(f"DELETE FROM knowledge_emb WHERE knowledge_id IN ({qmarks})", ids)
        conn.execute(f"DELETE FROM knowledge WHERE id IN ({qmarks})", ids)
    audit("knowledge", kid, "delete", f"ids={ids}", admin)
    return {"mode": "ok", "deleted": ids}


def purge_knowledge(kind: str = "stub", admin: str = "admin") -> dict:
    """일괄 삭제. kind: stub(수집 실패/스텁) | rejected | archived."""
    where = {
        "stub": "source='stub'",
        "rejected": "status='rejected'",
        "archived": "status='archived'",
    }.get(kind)
    if not where:
        return {"mode": "error", "message": "kind 는 stub|rejected|archived"}
    conn = db.get_conn()
    ids = [r["id"] for r in conn.execute(f"SELECT id FROM knowledge WHERE {where}").fetchall()]
    if ids:
        qmarks = ",".join("?" * len(ids))
        with tx() as c:
            c.execute(f"DELETE FROM knowledge_emb WHERE knowledge_id IN ({qmarks})", ids)
            c.execute(f"DELETE FROM knowledge WHERE id IN ({qmarks})", ids)
    audit("knowledge", None, f"purge:{kind}", f"count={len(ids)}", admin)
    return {"mode": "ok", "deleted": ids, "count": len(ids)}


def health() -> dict:
    conn = db.get_conn()
    emb = embeddings.get_embedder()
    counts = {t: conn.execute(f"SELECT COUNT(*) c FROM {t}").fetchone()["c"]
              for t in ("knowledge", "procedure", "procedure_run", "error_report", "query_log")}
    th = embeddings.thresholds()
    return {
        "llm": {"available": llm.available, "provider": llm.provider, "model": llm.model,
                "last_error": llm.last_error, "web_search": config.ENABLE_WEB_SEARCH},
        "embedder": {"name": emb.name, "dim": emb.dim, "kind": emb.kind, "thresholds": th},
        "counts": counts,
    }
