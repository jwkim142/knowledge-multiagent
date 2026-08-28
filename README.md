# 지식 축적 · 멀티에이전트 시스템 (로컬)

사용자 질의를 받아 **축적된 지식이 있으면 즉시 응답**, 없으면 **수집 에이전트가 수집 후 지식베이스에 추가**하고 알려주는 로컬 웹앱.
유사 입력은 **임베딩 유사도**로 감지해 `기존 사용 / 새로 만들기(new) / 변경(chg)` 을 물어본다.
업무(프로시저)를 정의해 반복 실행하며 결과가 축적되고, 오류 신고는 진단 후 **관리자 승인 구조**로 처리된다.

## 구성

| 계층 | 기술 |
|---|---|
| 백엔드 | Python + FastAPI (`backend/`) |
| 저장소 | SQLite (`data/knowledge.db`, 자동 생성) |
| 임베딩 | OpenAI(`text-embedding-3-small`) 또는 `sentence-transformers`(다국어) → 둘 다 없으면 내장 TF-IDF 자동 대체 |
| LLM | Anthropic Claude(`claude-opus-5`) **또는** OpenAI GPT(`gpt-4o-mini`) — `LLM_PROVIDER` 로 선택, 키 없으면 스텁 모드 |
| 프론트 | 단일 페이지 Vanilla JS (`frontend/`), FastAPI가 직접 서빙 (빌드 불필요) |

## 실행

```powershell
cd D:\claude\20260828
copy .env.example .env   # 필요 시 키 입력
powershell -ExecutionPolicy Bypass -File .\run.ps1
```

또는 수동:

```powershell
python -m pip install -r requirements.txt
$env:PYTHONPATH = (Get-Location)
python -m uvicorn backend.main:app --reload
```

브라우저에서 http://127.0.0.1:8000

## 에이전트 흐름

| 에이전트 | 역할 | 코드 |
|---|---|---|
| Orchestrator | 의도 분류(question/task/error) 후 분기 | `agents.handle_ask` |
| Retrieval | 임베딩 코사인 유사도로 유사 지식 검색 | `agents._search_knowledge` |
| Collection | 지식 부재 시 Claude로 수집·정리 | `llm.synthesize` |
| KnowledgeWriter | 중복/버전(v1→v2…) 관리하며 저장 | `agents._write_knowledge`, `resolve_similar` |
| TaskAgent | 정의된 업무를 입력값+참고지식으로 실행 | `agents.run_procedure` |
| ErrorReview | 오류 신고 진단 + 관리자 승인 대기 등록 | `agents.report_error`, `review_error` |

### 질의 분기 (유사도 임계값, `config.THRESHOLDS`)

- `score ≥ same` → **동일 입력**으로 보고 기존 지식 그대로 응답
- `similar ≤ score < same` → **유사 입력** → `use / new / chg` 선택 요청
- `score < similar` → 수집 에이전트 실행 → 새 지식 저장

`chg` 는 기존 항목을 `archived` 로 돌리고 `version+1` 새 레코드를 만든다(이력 보존).

### 신뢰도와 관리자 검토

- 수집 결과 `confidence < 0.4` 또는 스텁 응답 → `status = needs_review` 로 저장
- 관리자 탭에서 토큰(`ADMIN_TOKEN`, 기본 `admin`) 입력 후 **활성화 승인 / 반려**
- 검색·질의에는 `needs_review` 도 포함되어 중복 수집을 막음

### 오류 신고

접수 → 진단 에이전트가 `원인 가설 / 수정 방향 / 심각도 / 추정 영역` 부여 → `pending`
관리자가 `승인(approved) / 적용완료(applied) / 반려(rejected)` + 메모.
**코드는 자동 수정되지 않으며**, 관리자가 확인 후 직접 반영하는 구조.

## 주요 API

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | `/api/ask` | 질의 (`{input, force_new}`) |
| POST | `/api/ask/resolve` | 유사 분기 처리 (`{input, action:use\|new\|chg, knowledge_id}`) |
| GET | `/api/knowledge?query=&status=` | 지식 목록/검색 |
| GET | `/api/knowledge/{id}` | 상세 + 버전 이력 |
| GET/POST | `/api/procedures` | 업무 목록 / 생성 |
| POST | `/api/procedures/resolve` | 업무 유사 분기 |
| POST | `/api/procedures/{id}/run` | 업무 실행 |
| POST | `/api/errors` | 오류 신고 |
| GET | `/api/admin/review-queue` | (관리자) 검토 큐 |
| POST | `/api/admin/errors/{id}/review` | (관리자) 오류 검토 |
| POST | `/api/admin/knowledge/{id}/approve\|reject` | (관리자) 지식 승인/반려 |
| DELETE | `/api/admin/knowledge/{id}?with_versions=` | (관리자) 지식 영구 삭제 |
| POST | `/api/admin/knowledge/purge?kind=stub\|rejected\|archived` | (관리자) 일괄 삭제 |

관리자 경로는 `X-Admin-Token` 헤더 필요.

## 설정 (`.env`)

- `LLM_PROVIDER` : `auto` | `anthropic` | `openai`
- `ANTHROPIC_API_KEY`(`sk-ant-...`), `ANTHROPIC_MODEL`
- `OPENAI_API_KEY`(`sk-proj-...`/`sk-...`), `OPENAI_MODEL`, `OPENAI_BASE_URL`
- `EMBEDDING_BACKEND` : `auto` | `openai` | `st` | `voyage` | `tfidf`
- `OPENAI_EMBED_MODEL`, `ST_MODEL`, `VOYAGE_API_KEY`
- `ENABLE_WEB_SEARCH`(anthropic 전용), `ADMIN_TOKEN`, `HOST`, `PORT`
- `SIM_SAME` / `SIM_SIMILAR` : 유사도 임계값 강제

자세한 항목은 `.env.example`.

### OpenAI 키만 있을 때
```
LLM_PROVIDER=auto
OPENAI_API_KEY=sk-proj-...
```
`auto` 가 자동으로 GPT(`gpt-4o-mini`) + OpenAI 임베딩(`text-embedding-3-small`)을 씁니다.
`sentence-transformers` 설치 불필요.

## 임베딩 백엔드

- `EMBEDDING_BACKEND=auto`(기본): `sentence-transformers` 가 설치돼 있으면 다국어 신경망 모델
  (`paraphrase-multilingual-MiniLM-L12-v2`)을 사용. **최초 1회 모델 다운로드(~470MB)** 후 캐시되며,
  이후 서버 기동 시 로딩에 10~20초 소요(startup 에서 워밍업).
- 신경망 로딩이 부담되면 `EMBEDDING_BACKEND=tfidf` 로 두면 즉시 기동. 단 내장 TF-IDF(문자 n-gram)는
  **표현이 겹칠 때만** 유사도를 잡고 동의어·다국어에 약하다.
- 임계값이 안 맞으면 `.env` 의 `SIM_SAME` / `SIM_SIMILAR` 로 강제 조정.

## 참고 / 한계

- `ANTHROPIC_API_KEY` 가 없으면 수집·업무 실행이 스텁(플레이스홀더)으로 동작하고 모두 검토 대기로 쌓인다.
- 임베딩 백엔드를 바꾸면 기존 저장 벡터와 차원이 달라 검색 정확도가 떨어질 수 있다
  (지식 재저장 또는 `data/knowledge.db` 삭제 후 재구축 권장).
- 단일 사용자·로컬 용도. 인증/동시성/마이그레이션은 최소 수준.
