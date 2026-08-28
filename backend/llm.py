"""LLM 래퍼 — Anthropic Claude 또는 OpenAI GPT.

provider 결정 (config.LLM_PROVIDER):
  auto     : ANTHROPIC_API_KEY 있으면 anthropic, 아니면 OPENAI_API_KEY 있으면 openai
  anthropic: Claude (claude-opus-5 기본)
  openai   : GPT (gpt-4o-mini 기본)

자격증명이 없거나 호출이 실패하면 degraded(stub) 응답을 돌려주고,
호출부에서 status='needs_review' 로 저장하게 한다.
"""
from __future__ import annotations

import json
import os
import re
from typing import List, Optional

from . import config

_JSON_RE = re.compile(r"\{.*\}", re.DOTALL)


def _extract_json(text: str) -> dict:
    m = _JSON_RE.search(text or "")
    if not m:
        return {}
    try:
        return json.loads(m.group(0))
    except Exception:
        cleaned = re.sub(r",\s*([}\]])", r"\1", m.group(0))
        try:
            return json.loads(cleaned)
        except Exception:
            return {}


def _resolve_provider() -> str:
    p = config.LLM_PROVIDER
    if p in ("anthropic", "openai"):
        return p
    if config.ANTHROPIC_API_KEY:
        return "anthropic"
    if config.OPENAI_API_KEY:
        return "openai"
    return "none"


class LLM:
    def __init__(self) -> None:
        self.provider = _resolve_provider()
        self.available = False
        self._client = None
        self.last_error: Optional[str] = None

        if self.provider == "anthropic":
            self.model = config.ANTHROPIC_MODEL
            if not config.ANTHROPIC_API_KEY:
                self.last_error = "ANTHROPIC_API_KEY 미설정 — 스텁 모드"
                return
            try:
                import anthropic

                self._client = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY)
                self.available = True
            except Exception as exc:  # pragma: no cover
                self.last_error = f"anthropic 클라이언트 초기화 실패: {exc}"

        elif self.provider == "openai":
            self.model = config.OPENAI_MODEL
            if not config.OPENAI_API_KEY:
                self.last_error = "OPENAI_API_KEY 미설정 — 스텁 모드"
                return
            try:
                import openai

                kwargs = {"api_key": config.OPENAI_API_KEY}
                if config.OPENAI_BASE_URL:
                    kwargs["base_url"] = config.OPENAI_BASE_URL
                self._client = openai.OpenAI(**kwargs)
                self.available = True
            except Exception as exc:  # pragma: no cover
                self.last_error = f"openai 클라이언트 초기화 실패: {exc}"
        else:
            self.model = config.ANTHROPIC_MODEL
            self.last_error = "LLM 자격증명 없음 (ANTHROPIC_API_KEY/OPENAI_API_KEY) — 스텁 모드"

    # -- 내부 호출 -------------------------------------------------------
    def _call(self, system: str, user: str, max_tokens: Optional[int] = None,
              use_web: bool = False) -> str:
        assert self._client is not None
        mt = max_tokens or config.LLM_MAX_TOKENS

        if self.provider == "openai":
            resp = self._client.chat.completions.create(
                model=self.model,
                max_tokens=mt,
                messages=[
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
            )
            return (resp.choices[0].message.content or "").strip()

        # anthropic
        kwargs = dict(
            model=self.model,
            max_tokens=mt,
            system=system,
            messages=[{"role": "user", "content": user}],
        )
        if use_web and config.ENABLE_WEB_SEARCH:
            kwargs["tools"] = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 4}]
        messages = kwargs["messages"]
        for _ in range(4):  # pause_turn(server tool) 대비
            resp = self._client.messages.create(**kwargs)
            if getattr(resp, "stop_reason", None) == "pause_turn":
                messages.append({"role": "assistant", "content": resp.content})
                kwargs["messages"] = messages
                continue
            parts = [b.text for b in resp.content if getattr(b, "type", None) == "text"]
            return "\n".join(parts).strip()
        return ""

    # -- 기능 ---------------------------------------------------------------
    def synthesize(self, question: str, context: List[str]) -> dict:
        if not self.available:
            return {
                "content": f"[자동 수집 실패 — 관리자 검토 필요]\n\n질문: {question}\n\n"
                           f"({self.last_error})",
                "summary": question[:120], "tags": [], "confidence": 0.15, "source": "stub",
            }
        ctx = "\n\n".join(f"- {c}" for c in context if c) or "(없음)"
        system = (
            "당신은 사내 지식베이스의 '수집 에이전트'입니다. 사용자의 질문에 대해 "
            "정확하고 구조화된 한국어 설명을 작성하세요. 모르면 모른다고 하세요. "
            "반드시 아래 JSON 형식 하나만 출력하세요(코드블록 금지):\n"
            '{"content": "마크다운 본문", "summary": "1~2문장 요약", '
            '"tags": ["키워드", ...], "confidence": 0.0~1.0}'
        )
        user = (
            f"질문:\n{question}\n\n"
            f"참고 — 기존 지식베이스의 유사 항목(중복/모순 피하기용):\n{ctx}\n\n"
            "위 질문에 답하는 지식 항목을 작성하세요."
        )
        try:
            raw = self._call(system, user, use_web=True)
            data = _extract_json(raw)
            if not data.get("content"):
                data = {"content": raw or "(빈 응답)", "summary": question[:120],
                        "tags": [], "confidence": 0.4}
            data.setdefault("summary", question[:120])
            data.setdefault("tags", [])
            data["tags"] = [str(t) for t in (data.get("tags") or [])][:12]
            try:
                data["confidence"] = max(0.0, min(1.0, float(data.get("confidence", 0.6))))
            except Exception:
                data["confidence"] = 0.6
            data["source"] = f"{self.provider}"
            return data
        except Exception as exc:
            self.last_error = str(exc)
            return {
                "content": f"[수집 중 오류: {exc}]\n\n질문: {question}",
                "summary": question[:120], "tags": [], "confidence": 0.15, "source": "stub",
            }

    def classify_intent(self, text: str) -> str:
        lowered = text.lower()
        error_kw = ["오류", "에러", "안돼", "안 돼", "안됨", "버그", "bug", "error", "실패", "깨졌", "이상해", "먹통"]
        if any(k in lowered for k in error_kw):
            return "error"
        if not self.available:
            return "question"
        try:
            system = ("사용자 입력의 의도를 하나로 분류하세요. "
                      "question(지식 질의) | task(업무 처리 요청) | error(시스템 오류 신고). "
                      "JSON 한 개만: {\"intent\": \"question|task|error\"}")
            data = _extract_json(self._call(system, text, max_tokens=200))
            it = data.get("intent")
            return it if it in ("question", "task", "error") else "question"
        except Exception:
            return "question"

    def diagnose_error(self, description: str, context: str) -> dict:
        if not self.available:
            return {"diagnosis": f"(LLM 미가동: {self.last_error}) 관리자가 직접 확인 필요.",
                    "suggested_fix": "", "likely_area": "unknown", "severity": "medium"}
        system = (
            "당신은 이 지식/업무 시스템의 QA 분석가입니다. 사용자가 보고한 오류를 분석해 "
            "원인 가설과 수정 방향을 제시하세요. 코드를 직접 고치지는 않습니다. "
            "JSON 하나만: {\"diagnosis\": \"...\", \"suggested_fix\": \"...\", "
            "\"likely_area\": \"ask|knowledge|procedure|embedding|llm|ui|db|unknown\", "
            "\"severity\": \"low|medium|high\"}"
        )
        user = f"오류 설명:\n{description}\n\n시스템 컨텍스트:\n{context}"
        try:
            data = _extract_json(self._call(system, user, max_tokens=2000))
            data.setdefault("diagnosis", "(분석 실패)")
            data.setdefault("suggested_fix", "")
            data.setdefault("likely_area", "unknown")
            sev = data.get("severity", "medium")
            data["severity"] = sev if sev in ("low", "medium", "high") else "medium"
            return data
        except Exception as exc:
            self.last_error = str(exc)
            return {"diagnosis": f"(분석 오류: {exc})", "suggested_fix": "",
                    "likely_area": "unknown", "severity": "medium"}

    def run_procedure(self, name: str, instruction: str, fields: list, inputs: dict,
                      kb_context: str) -> str:
        filled = "\n".join(f"- {f.get('label', f.get('key'))}: {inputs.get(f.get('key'), '')}" for f in fields)
        if not self.available:
            return f"[LLM 미가동 — 입력만 기록됨]\n업무: {name}\n\n입력값:\n{filled}"
        system = (
            "당신은 정의된 '업무 프로시저'를 실행하는 실무 에이전트입니다. "
            "업무 지침과 입력값, 참고 지식을 사용해 결과물을 한국어로 작성하세요."
        )
        user = (
            f"업무명: {name}\n\n업무 지침:\n{instruction or '(지침 없음 — 입력값을 바탕으로 합리적으로 처리)'}\n\n"
            f"입력값:\n{filled}\n\n참고 지식:\n{kb_context or '(없음)'}\n\n결과물을 작성하세요."
        )
        try:
            return self._call(system, user) or "(빈 응답)"
        except Exception as exc:
            self.last_error = str(exc)
            return f"[실행 오류: {exc}]\n\n입력값:\n{filled}"


llm = LLM()
