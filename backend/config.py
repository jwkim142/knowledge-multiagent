"""환경 설정 로더. 외부 의존성 없이 .env 파일을 직접 파싱한다."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
DATA_DIR.mkdir(exist_ok=True)


def _load_env_file() -> None:
    for candidate in (ROOT / ".env", DATA_DIR / ".env"):
        if not candidate.exists():
            continue
        for raw in candidate.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if value:  # .env 값이 있으면 기존 환경변수보다 우선(로컬 앱 관례)
                os.environ[key] = value
            else:
                os.environ.setdefault(key, value)


_load_env_file()


def _flag(name: str, default: str = "0") -> bool:
    return os.environ.get(name, default).lower() in ("1", "true", "yes", "on")


# --- LLM -------------------------------------------------------------------
# auto | anthropic | openai
LLM_PROVIDER = os.environ.get("LLM_PROVIDER", "auto").lower()
ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY", "")
ANTHROPIC_MODEL = os.environ.get("ANTHROPIC_MODEL", "claude-opus-5")
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "")
OPENAI_MODEL = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
OPENAI_BASE_URL = os.environ.get("OPENAI_BASE_URL", "")
ENABLE_WEB_SEARCH = _flag("ENABLE_WEB_SEARCH")
LLM_MAX_TOKENS = int(os.environ.get("LLM_MAX_TOKENS", "8000"))

# --- 임베딩 --------------------------------------------------------------
# auto | openai | st (sentence-transformers) | voyage | tfidf
EMBEDDING_BACKEND = os.environ.get("EMBEDDING_BACKEND", "auto").lower()
ST_MODEL = os.environ.get("ST_MODEL", "paraphrase-multilingual-MiniLM-L12-v2")
OPENAI_EMBED_MODEL = os.environ.get("OPENAI_EMBED_MODEL", "text-embedding-3-small")
VOYAGE_API_KEY = os.environ.get("VOYAGE_API_KEY", "")
VOYAGE_MODEL = os.environ.get("VOYAGE_MODEL", "voyage-3")

# --- 유사도 임계값 (백엔드별) -----------------------------------------
# same  : 이 이상이면 사실상 동일 입력 → 기존 지식 그대로 응답
# similar: 이 이상이면 "유사 입력" → 사용자에게 use/new/chg 확인
THRESHOLDS = {
    "neural": {"same": 0.88, "similar": 0.62},
    "tfidf": {"same": 0.82, "similar": 0.45},
}
# 개별 override: SIM_SAME / SIM_SIMILAR (env, float)
if os.environ.get("SIM_SAME"):
    for _k in THRESHOLDS:
        THRESHOLDS[_k]["same"] = float(os.environ["SIM_SAME"])
if os.environ.get("SIM_SIMILAR"):
    for _k in THRESHOLDS:
        THRESHOLDS[_k]["similar"] = float(os.environ["SIM_SIMILAR"])

# --- 서버 / 관리자 ------------------------------------------------------
DB_PATH = os.environ.get("DB_PATH", str(DATA_DIR / "knowledge.db"))
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "admin")
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
