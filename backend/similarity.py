"""임베딩 벡터 + 저장된 코퍼스로 유사도 검색 및 분기 판정."""
from __future__ import annotations

import difflib
from dataclasses import dataclass
from typing import List, Sequence

import numpy as np

from . import embeddings


@dataclass
class Match:
    id: int
    score: float          # 코사인 (임베딩)
    lexical: float         # difflib 문자열 비율 (보조 지표)
    row: dict

    def to_dict(self) -> dict:
        d = dict(self.row)
        d["score"] = round(self.score, 4)
        d["lexical"] = round(self.lexical, 4)
        return d


def rank(query_text: str, query_vec: np.ndarray, corpus: Sequence[dict], vec_key: str = "_vec",
         top_k: int = 5) -> List[Match]:
    if not len(corpus):
        return []
    mat = np.vstack([c[vec_key] for c in corpus]).astype(np.float32)
    qv = np.asarray(query_vec, dtype=np.float32).reshape(-1)
    sims = mat @ qv
    order = np.argsort(-sims)[:top_k]
    out: List[Match] = []
    for i in order:
        row = corpus[int(i)]
        text = row.get("question") or row.get("name") or row.get("topic") or ""
        lex = difflib.SequenceMatcher(None, query_text.lower(), str(text).lower()).ratio()
        out.append(Match(id=row["id"], score=float(sims[int(i)]), lexical=lex, row={k: v for k, v in row.items() if not k.startswith("_")}))
    return out


def classify(matches: List[Match]) -> str:
    """best 매치 기준으로 'duplicate' | 'similar' | 'none' 판정."""
    if not matches:
        return "none"
    th = embeddings.thresholds()
    best = matches[0].score
    if best >= th["same"]:
        return "duplicate"
    if best >= th["similar"]:
        return "similar"
    return "none"
