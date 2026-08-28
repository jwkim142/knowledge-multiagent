-- 지식 축적 멀티에이전트 시스템 — Supabase (Postgres + pgvector)
-- 임베딩 차원은 OpenAI text-embedding-3-small 기준 1536.

create extension if not exists vector;

-- ---------------------------------------------------------------- knowledge
create table if not exists knowledge (
    id            bigint generated always as identity primary key,
    topic         text not null,
    question      text not null,
    content       text not null,
    summary       text,
    tags          text,
    source        text,
    status        text not null default 'active',   -- active|needs_review|archived|rejected
    confidence    real default 0.5,
    version       int  not null default 1,
    root_id       bigint,
    supersedes_id bigint,
    created_by    text default 'system',
    embedding     vector(1536),
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
);
create index if not exists knowledge_status_idx on knowledge (status);
create index if not exists knowledge_root_idx   on knowledge (root_id);
create index if not exists knowledge_embed_idx
    on knowledge using ivfflat (embedding vector_cosine_ops) with (lists = 100);

-- --------------------------------------------------------------- procedure
create table if not exists procedure (
    id            bigint generated always as identity primary key,
    name          text not null,
    description   text,
    input_fields  jsonb not null default '[]'::jsonb,
    instruction   text,
    status        text not null default 'active',
    version       int  not null default 1,
    root_id       bigint,
    supersedes_id bigint,
    embedding     vector(1536),
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
);
create index if not exists procedure_status_idx on procedure (status);
create index if not exists procedure_embed_idx
    on procedure using ivfflat (embedding vector_cosine_ops) with (lists = 100);

create table if not exists procedure_run (
    id            bigint generated always as identity primary key,
    procedure_id  bigint not null references procedure(id) on delete cascade,
    inputs        jsonb not null,
    output        text,
    created_at    timestamptz not null default now()
);

-- ------------------------------------------------------------- query_log
create table if not exists query_log (
    id           bigint generated always as identity primary key,
    user_input   text not null,
    intent       text,
    action       text,
    knowledge_id bigint,
    similarity   real,
    created_at   timestamptz not null default now()
);

-- ----------------------------------------------------------- error_report
create table if not exists error_report (
    id            bigint generated always as identity primary key,
    reporter      text,
    description   text not null,
    context       text,
    diagnosis     text,
    suggested_fix text,
    likely_area   text,
    severity      text,
    status        text not null default 'pending',   -- pending|approved|rejected|applied
    admin_note    text,
    reviewed_by   text,
    reviewed_at   timestamptz,
    created_at    timestamptz not null default now()
);

-- ------------------------------------------------------------- audit_log
create table if not exists audit_log (
    id         bigint generated always as identity primary key,
    entity     text not null,
    entity_id  bigint,
    action     text not null,
    detail     text,
    actor      text,
    created_at timestamptz not null default now()
);

-- =============================================== 유사도 검색 RPC (코사인)
create or replace function match_knowledge(
    query_embedding vector(1536),
    match_count     int  default 5,
    include_review  boolean default true
)
returns table (
    id bigint, topic text, question text, content text, summary text,
    tags text, source text, status text, confidence real,
    version int, root_id bigint, score float
)
language sql stable
as $$
    select k.id, k.topic, k.question, k.content, k.summary, k.tags, k.source,
           k.status, k.confidence, k.version, k.root_id,
           1 - (k.embedding <=> query_embedding) as score
    from knowledge k
    where k.embedding is not null
      and (
        (include_review and k.status in ('active','needs_review'))
        or (not include_review and k.status = 'active')
      )
    order by k.embedding <=> query_embedding
    limit match_count;
$$;

create or replace function match_procedures(
    query_embedding vector(1536),
    match_count     int default 5
)
returns table (
    id bigint, name text, description text, status text, version int, root_id bigint, score float
)
language sql stable
as $$
    select p.id, p.name, p.description, p.status, p.version, p.root_id,
           1 - (p.embedding <=> query_embedding) as score
    from procedure p
    where p.embedding is not null and p.status = 'active'
    order by p.embedding <=> query_embedding
    limit match_count;
$$;

-- =============================================== RLS
-- 서버(Route Handler)는 service_role 키로 접속하므로 RLS를 우회한다.
-- anon/authenticated 클라이언트의 직접 접근은 차단(정책 없음 = 거부).
alter table knowledge      enable row level security;
alter table procedure      enable row level security;
alter table procedure_run  enable row level security;
alter table query_log      enable row level security;
alter table error_report   enable row level security;
alter table audit_log      enable row level security;
