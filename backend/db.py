"""SQLite 스키마 및 저수준 헬퍼."""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator

from . import config

_local = threading.local()

SCHEMA = """
CREATE TABLE IF NOT EXISTS knowledge (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    topic         TEXT NOT NULL,
    question      TEXT NOT NULL,
    content       TEXT NOT NULL,
    summary       TEXT,
    tags          TEXT,
    source        TEXT,
    status        TEXT NOT NULL DEFAULT 'active',   -- active|needs_review|archived|rejected
    confidence    REAL DEFAULT 0.5,
    version       INTEGER NOT NULL DEFAULT 1,
    root_id       INTEGER,
    supersedes_id INTEGER,
    created_by    TEXT DEFAULT 'system',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_emb (
    knowledge_id INTEGER PRIMARY KEY,
    dim          INTEGER NOT NULL,
    backend      TEXT NOT NULL,
    vec          BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS query_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_input   TEXT NOT NULL,
    intent       TEXT,
    action       TEXT,
    knowledge_id INTEGER,
    similarity   REAL,
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS procedure (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    description   TEXT,
    input_fields  TEXT NOT NULL,   -- JSON: [{"key","label","required"}]
    instruction   TEXT,
    status        TEXT NOT NULL DEFAULT 'active',
    version       INTEGER NOT NULL DEFAULT 1,
    root_id       INTEGER,
    supersedes_id INTEGER,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS procedure_emb (
    procedure_id INTEGER PRIMARY KEY,
    dim          INTEGER NOT NULL,
    backend      TEXT NOT NULL,
    vec          BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS procedure_run (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    procedure_id INTEGER NOT NULL,
    inputs       TEXT NOT NULL,
    output       TEXT,
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS error_report (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter      TEXT,
    description   TEXT NOT NULL,
    context       TEXT,
    diagnosis     TEXT,
    suggested_fix TEXT,
    likely_area   TEXT,
    severity      TEXT,
    status        TEXT NOT NULL DEFAULT 'pending',  -- pending|approved|rejected|applied
    admin_note    TEXT,
    reviewed_by   TEXT,
    reviewed_at   TEXT,
    created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    entity     TEXT NOT NULL,
    entity_id  INTEGER,
    action     TEXT NOT NULL,
    detail     TEXT,
    actor      TEXT,
    created_at TEXT NOT NULL
);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(config.DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def get_conn() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = _connect()
        conn.executescript(SCHEMA)  # 스레드별 첫 연결에서 스키마 보장(멱등)
        conn.commit()
        _local.conn = conn
    return conn


@contextmanager
def tx() -> Iterator[sqlite3.Connection]:
    conn = get_conn()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def init_db() -> None:
    conn = get_conn()
    conn.executescript(SCHEMA)
    conn.commit()


def audit(entity: str, entity_id: int | None, action: str, detail: str = "", actor: str = "system") -> None:
    with tx() as conn:
        conn.execute(
            "INSERT INTO audit_log(entity, entity_id, action, detail, actor, created_at) VALUES (?,?,?,?,?,?)",
            (entity, entity_id, action, detail, actor, now()),
        )
