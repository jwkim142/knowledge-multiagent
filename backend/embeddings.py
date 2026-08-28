"""임베딩 백엔드 추상화.

우선순위(EMBEDDING_BACKEND=auto):
  1. sentence-transformers (설치되어 있으면) -> 다국어 신경망 임베딩
  2. voyage (VOYAGE_API_KEY 있으면)
  3. 내장 해싱 문자 n-gram TF-IDF (의존성 numpy 뿐, 오프라인 동작)

모든 벡터는 L2 정규화되어 저장되므로 코사인 유사도 == 내적.
"""
from __future__ import annotations

import hashlib
import math
import re
from typing import List

import numpy as np

from . import config

_WORD_RE = re.compile(r"[0-9A-Za-z가-힣]+")


def _l2_normalize(mat: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return mat / norms


class HashingTfidf:
    """해시 트릭 기반 문자 n-gram 벡터라이저. 학습(코퍼스) 불필요."""

    name = "tfidf"
    kind = "tfidf"

    def __init__(self, dim: int = 1024, ngrams=(2, 3, 4)) -> None:
        self.dim = dim
        self.ngrams = ngrams

    def _tokens(self, text: str) -> List[str]:
        text = text.lower().strip()
        words = _WORD_RE.findall(text)
        norm = " ".join(words)
        toks: List[str] = list(words)  # 단어 단위도 포함
        padded = f" {norm} "
        for n in self.ngrams:
            if len(padded) < n:
                continue
            for i in range(len(padded) - n + 1):
                toks.append(padded[i : i + n])
        return toks

    def encode(self, texts: List[str]) -> np.ndarray:
        out = np.zeros((len(texts), self.dim), dtype=np.float32)
        for row, text in enumerate(texts):
            counts: dict[int, int] = {}
            for tok in self._tokens(text or ""):
                h = int.from_bytes(hashlib.md5(tok.encode("utf-8")).digest()[:8], "little")
                idx = h % self.dim
                counts[idx] = counts.get(idx, 0) + 1
            for idx, cnt in counts.items():
                out[row, idx] = 1.0 + math.log(cnt)  # sublinear tf
        return _l2_normalize(out)


class SentenceTransformerEmbedder:
    name = "sentence-transformers"
    kind = "neural"

    def __init__(self, model_name: str) -> None:
        from sentence_transformers import SentenceTransformer  # type: ignore

        self._model = SentenceTransformer(model_name)
        self.dim = int(self._model.get_sentence_embedding_dimension())
        self.name = f"st:{model_name}"

    def encode(self, texts: List[str]) -> np.ndarray:
        vecs = self._model.encode(texts, normalize_embeddings=True, convert_to_numpy=True)
        return np.asarray(vecs, dtype=np.float32)


class OpenAIEmbedder:
    name = "openai"
    kind = "neural"

    def __init__(self, api_key: str, model_name: str) -> None:
        import openai

        kwargs = {"api_key": api_key}
        if config.OPENAI_BASE_URL:
            kwargs["base_url"] = config.OPENAI_BASE_URL
        self._client = openai.OpenAI(**kwargs)
        self._model = model_name
        self.dim = 3072 if "large" in model_name else 1536
        self.name = f"openai:{model_name}"

    def encode(self, texts: List[str]) -> np.ndarray:
        texts = [(t or " ")[:8000] for t in texts]
        res = self._client.embeddings.create(model=self._model, input=texts)
        vecs = np.asarray([d.embedding for d in res.data], dtype=np.float32)
        return _l2_normalize(vecs)


class VoyageEmbedder:
    name = "voyage"
    kind = "neural"

    def __init__(self, api_key: str, model_name: str) -> None:
        import voyageai  # type: ignore

        self._client = voyageai.Client(api_key=api_key)
        self._model = model_name
        self.dim = 1024
        self.name = f"voyage:{model_name}"

    def encode(self, texts: List[str]) -> np.ndarray:
        res = self._client.embed(texts, model=self._model)
        return _l2_normalize(np.asarray(res.embeddings, dtype=np.float32))


_EMBEDDER = None


def get_embedder():
    global _EMBEDDER
    if _EMBEDDER is not None:
        return _EMBEDDER

    backend = config.EMBEDDING_BACKEND
    if backend == "auto":
        order = ["openai", "st", "voyage", "tfidf"]
    else:
        order = [backend]

    for choice in order:
        try:
            if choice == "openai":
                if not config.OPENAI_API_KEY:
                    continue
                _EMBEDDER = OpenAIEmbedder(config.OPENAI_API_KEY, config.OPENAI_EMBED_MODEL)
            elif choice == "st":
                _EMBEDDER = SentenceTransformerEmbedder(config.ST_MODEL)
            elif choice == "voyage":
                if not config.VOYAGE_API_KEY:
                    continue
                _EMBEDDER = VoyageEmbedder(config.VOYAGE_API_KEY, config.VOYAGE_MODEL)
            elif choice == "tfidf":
                _EMBEDDER = HashingTfidf()
            if _EMBEDDER is not None:
                return _EMBEDDER
        except Exception as exc:  # pragma: no cover - 설치/네트워크 환경차
            print(f"[embeddings] backend '{choice}' unavailable: {exc}")
            continue

    _EMBEDDER = HashingTfidf()
    return _EMBEDDER


def thresholds() -> dict:
    emb = get_embedder()
    return config.THRESHOLDS["neural" if emb.kind == "neural" else "tfidf"]


def to_blob(vec: np.ndarray) -> bytes:
    return np.asarray(vec, dtype=np.float32).tobytes()


def from_blob(blob: bytes, dim: int) -> np.ndarray:
    return np.frombuffer(blob, dtype=np.float32, count=dim)
