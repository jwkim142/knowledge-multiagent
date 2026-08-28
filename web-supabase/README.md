# 지식 축적 · 멀티에이전트 시스템 — Web (Supabase + Vercel)

`main` 브랜치의 로컬 Python/FastAPI/SQLite 버전을 **Next.js(App Router) + Supabase(Postgres+pgvector) + OpenAI** 로 이식한 것.
Vercel 배포용. (이 폴더가 프로젝트 루트 — Vercel "Root Directory" 를 `web-supabase` 로 지정)

## 아키텍처

| 계층 | 기술 |
|---|---|
| 프론트 | Next.js 15 App Router, 단일 클라이언트 컴포넌트 `app/page.tsx` |
| API | Route Handlers (`app/api/**/route.ts`) — Node 런타임, 서버리스 |
| DB | Supabase Postgres + `pgvector` (`vector(1536)` 컬럼, 코사인 `<=>`) |
| 유사도 검색 | RPC `match_knowledge`, `match_procedures` (마이그레이션에 포함) |
| LLM | OpenAI `gpt-4o-mini` (`lib/openai.ts`) |
| 임베딩 | OpenAI `text-embedding-3-small` (1536차원) |
| 인증 | 관리자 API 는 `X-Admin-Token` 헤더 (`ADMIN_TOKEN`) |

에이전트 흐름은 로컬 버전과 동일: 질의 → 임베딩 검색 → `duplicate`면 즉시 응답 / `similar`면 use·new·chg / `none`이면 수집·저장.
업무(프로시저) 정의·실행·축적, 오류 신고 → 진단 에이전트 → 관리자 승인(코드 자동수정 없음).

## 설정

### 1. Supabase 프로젝트

1. supabase.com 에서 프로젝트 생성
2. SQL Editor 에 `supabase/migrations/0001_init.sql` 전체 실행
   (또는 Supabase CLI: `supabase db push`)
3. Project Settings → API 에서 **Project URL** 과 **service_role** 키 복사

### 2. 환경변수

`.env.local.example` → `.env.local` 복사 후 채우기:

```
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...           # service_role (서버 전용)
OPENAI_API_KEY=sk-proj-...
OPENAI_MODEL=gpt-4o-mini
OPENAI_EMBED_MODEL=text-embedding-3-small
ADMIN_TOKEN=admin
SIM_SAME=0.86
SIM_SIMILAR=0.60
```

### 3. 로컬 실행

```bash
cd web-supabase
npm install
npm run dev
```
→ http://localhost:3000

## Vercel 배포

1. 이 저장소를 GitHub 에 push (`supabase-vercel` 브랜치)
2. Vercel → New Project → 저장소 선택
3. **Root Directory** = `web-supabase`
4. Environment Variables 에 위 값들 등록 (`SUPABASE_SERVICE_ROLE_KEY` 등은 서버 전용 — `NEXT_PUBLIC_` 접두사 절대 금지)
5. Deploy

> v0.dev 를 쓸 경우: `app/page.tsx` 를 붙여넣어 UI 를 다듬고, API 라우트와 `lib/` 는 그대로 유지.

## 임베딩 차원 변경 시

`OPENAI_EMBED_MODEL` 을 `text-embedding-3-large`(3072) 로 바꾸면 마이그레이션의 `vector(1536)` →
`vector(3072)` 로 수정하고 RPC 시그니처도 함께 바꿔야 한다. 인덱스 재생성 필요.

## 주요 API

로컬 버전과 동일. 관리자 지식 승인/반려는 `PATCH /api/admin/knowledge/{id}` `{action:"approve"|"reject"}`,
삭제는 `DELETE /api/admin/knowledge/{id}?with_versions=`, 일괄정리는 `POST /api/admin/knowledge/purge?kind=stub`.
