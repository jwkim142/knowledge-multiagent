"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// ------------------------------------------------------------- api helper
async function api(path: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(opts.headers as Record<string, string>),
  };
  const token = typeof window !== "undefined" ? localStorage.getItem("adminToken") : null;
  if (token) headers["X-Admin-Token"] = token;
  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.message || `HTTP ${res.status}`);
  return data;
}

function kBadges(k: any) {
  const s = ({ active: "green", needs_review: "amber", archived: "", rejected: "red" } as any)[k.status] || "";
  return (
    <span>
      <span className={`badge ${s}`}>{k.status}</span>
      <span className="badge blue">v{k.version}</span>
      <span className="badge">{k.source || ""}</span>
      <span className="badge">신뢰도 {(k.confidence ?? 0).toFixed(2)}</span>
      {k.tags?.length ? <span className="badge">{k.tags.join(", ")}</span> : null}
    </span>
  );
}

// ================================================================= Health
function Health({ nonce }: { nonce: number }) {
  const [h, setH] = useState<any>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api("/api/health").then(setH).catch((e) => setErr(e.message));
  }, [nonce]);
  if (err) return <div className="health">상태 조회 실패: {err}</div>;
  if (!h) return <div className="health">…</div>;
  return (
    <div className="health">
      LLM <b>{h.llm.available ? "가동" : "스텁"}</b> {h.llm.provider}/{h.llm.model} · 임베딩{" "}
      <b>{h.embedder.name}</b> d{h.embedder.dim} · DB <b>{h.db.ok ? "OK" : "오류"}</b> · 지식{" "}
      <b>{h.counts.knowledge}</b> · 업무 <b>{h.counts.procedure}</b> · 오류 <b>{h.counts.error_report}</b>
      {h.llm.last_error ? <span title={h.llm.last_error}> · ⚠</span> : null}
    </div>
  );
}

// =================================================================== Ask
function Answer({ r, onOpenKb }: { r: any; onOpenKb: (id: number) => void }) {
  const k = r.knowledge;
  return (
    <div className="card">
      <div>
        {kBadges(k)}
        {r.similarity != null && <span className="badge blue">유사도 {(+r.similarity).toFixed(3)}</span>}
      </div>
      <h3>{k.topic}</h3>
      <div className="answer">{k.content}</div>
      {r.note && <p className="muted">{r.note}</p>}
      {r.versions?.length > 1 && (
        <p className="muted">버전 이력: {r.versions.map((v: any) => `#${v.id} v${v.version}(${v.status})`).join(" → ")}</p>
      )}
      {r.alternatives?.length > 0 && (
        <>
          <label>관련 지식</label>
          {r.alternatives.map((a: any) => (
            <div className="cand" key={a.id} style={{ display: "flex", justifyContent: "space-between" }}>
              <span>
                {a.topic} <span className="meta">(유사도 {(+a.score).toFixed(3)})</span>
              </span>
              <button onClick={() => onOpenKb(a.id)}>열기</button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function SimilarPrompt({
  r,
  onResolved,
  onOpenKb,
}: {
  r: any;
  onResolved: (res: any) => void;
  onOpenKb: (id: number) => void;
}) {
  const [sel, setSel] = useState<number>(r.candidates[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  const go = async (action: string) => {
    setBusy(true);
    try {
      const res = await api("/api/ask/resolve", {
        method: "POST",
        body: JSON.stringify({ input: r.pending_input, action, knowledge_id: sel || r.candidates[0].id }),
      });
      onResolved(res);
    } catch (e: any) {
      alert(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <p>
        <b>{r.message}</b> <span className="muted">— 아래 저장된 내용을 확인하고 선택하세요.</span>
      </p>
      {r.candidates.map((c: any) => (
        <div className={`cand ${sel === c.id ? "selected" : ""}`} key={c.id}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <span>
              {c.topic}{" "}
              <span className="meta">
                유사도 {(+c.score).toFixed(3)} · v{c.version} · {c.status} · #{c.id}
              </span>
            </span>
            <span>
              <button onClick={() => setSel(c.id)}>{sel === c.id ? "선택됨" : "선택"}</button>{" "}
              <button onClick={() => onOpenKb(c.id)}>열기</button>
            </span>
          </div>
          <div className="answer" style={{ marginTop: 8, maxHeight: 220, overflow: "auto" }}>
            {c.content || c.summary || "(내용 없음)"}
          </div>
        </div>
      ))}
      <div className="row">
        <button className="ok" disabled={busy} onClick={() => go("use")}>
          이 내용 사용 (use)
        </button>
        <button className="primary" disabled={busy} onClick={() => go("new")}>
          새로 수집 (new)
        </button>
        <button className="danger" disabled={busy} onClick={() => go("chg")}>
          선택 항목 갱신 (chg)
        </button>
      </div>
    </div>
  );
}

function AskTab({ onOpenKb, bump }: { onOpenKb: (id: number) => void; bump: () => void }) {
  const [input, setInput] = useState("");
  const [forceNew, setForceNew] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const ask = async () => {
    if (!input.trim()) return;
    setBusy(true);
    setErr("");
    setResult(null);
    try {
      const r = await api("/api/ask", { method: "POST", body: JSON.stringify({ input, force_new: forceNew }) });
      setResult(r);
      bump();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <div className="card">
        <label>알고 싶은 내용</label>
        <textarea rows={3} value={input} onChange={(e) => setInput(e.target.value)} placeholder="예) 우리 회사 휴가 신청 절차는?" />
        <div className="row">
          <label className="chk">
            <input type="checkbox" checked={forceNew} onChange={(e) => setForceNew(e.target.checked)} /> 기존 무시하고 새로 수집
          </label>
          <button className="primary" disabled={busy} onClick={ask}>
            질의
          </button>
        </div>
      </div>
      {busy && <p className="spinner">에이전트 처리 중…</p>}
      {err && <p className="badge red">{err}</p>}
      {result?.mode === "answer" && <Answer r={result} onOpenKb={onOpenKb} />}
      {result?.mode === "similar" && (
        <SimilarPrompt
          r={result}
          onOpenKb={onOpenKb}
          onResolved={(res) => {
            setResult(res);
            bump();
          }}
        />
      )}
      {result?.mode === "redirect" && (
        <div className="card">
          <p className="badge amber">안내</p>
          <p>{result.message}</p>
        </div>
      )}
      {result?.mode === "error" && <div className="card"><p className="badge red">{result.message}</p></div>}
    </section>
  );
}

// ============================================================ Knowledge
function KbTab({ openId, bump }: { openId: number | null; bump: () => void }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [items, setItems] = useState<any[]>([]);
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    const { items } = await api(`/api/knowledge?query=${encodeURIComponent(query)}&status=${status}`);
    setItems(items);
  }, [query, status]);

  const open = useCallback(async (id: number) => {
    const d = await api(`/api/knowledge/${id}`);
    setDetail(d);
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (openId) open(openId);
  }, [openId, open]);

  const del = async (id: number, all: boolean) => {
    if (!localStorage.getItem("adminToken")) return alert("관리자 탭에서 토큰을 먼저 입력하세요");
    if (!confirm(`지식 #${id}${all ? " 의 전체 버전" : ""} 을(를) 영구 삭제할까요?`)) return;
    await api(`/api/admin/knowledge/${id}?with_versions=${all}`, { method: "DELETE" });
    setDetail(null);
    load();
    bump();
  };

  return (
    <section>
      <div className="card">
        <div className="row">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && load()}
            placeholder="지식 검색 (임베딩 유사도)"
          />
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">전체(활성+검토대기)</option>
            <option value="active">활성</option>
            <option value="needs_review">검토 대기</option>
            <option value="archived">보관(이전 버전)</option>
            <option value="rejected">반려</option>
          </select>
          <button onClick={load}>검색</button>
        </div>
      </div>
      {items.length ? (
        items.map((k) => (
          <div className="list-item" key={k.id} onClick={() => open(k.id)}>
            <h4>{k.topic}</h4>
            <div className="meta">
              {kBadges(k)} {k.score != null ? `· 유사도 ${(+k.score).toFixed(3)}` : ""} · {k.updated_at}
            </div>
          </div>
        ))
      ) : (
        <p className="muted">항목이 없습니다.</p>
      )}
      {detail && (
        <div className="card">
          <div>
            {kBadges(detail.knowledge)} <span className="badge">#{detail.knowledge.id}</span>
          </div>
          <h3>{detail.knowledge.topic}</h3>
          <p className="muted">원 질문: {detail.knowledge.question}</p>
          <div className="answer">{detail.knowledge.content}</div>
          <p className="muted">요약: {detail.knowledge.summary || "-"}</p>
          <p className="muted">
            버전: {detail.versions.map((v: any) => `#${v.id} v${v.version}(${v.status})`).join(" → ")}
          </p>
          <div className="row">
            <button className="danger" onClick={() => del(detail.knowledge.id, false)}>
              이 항목 삭제
            </button>
            {detail.versions.length > 1 && (
              <button className="danger" onClick={() => del(detail.knowledge.id, true)}>
                전체 버전 삭제
              </button>
            )}
          </div>
          <p className="muted">삭제는 관리자 토큰이 필요합니다.</p>
        </div>
      )}
    </section>
  );
}

// ============================================================ Procedure
function ProcTab({ bump }: { bump: () => void }) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [instruction, setInstruction] = useState("");
  const [fields, setFields] = useState<any[]>([{ key: "topic", label: "주제", required: true }]);
  const [list, setList] = useState<any[]>([]);
  const [createMsg, setCreateMsg] = useState<any>(null);
  const [open, setOpen] = useState<any>(null);
  const [runOut, setRunOut] = useState<any>(null);
  const [runBusy, setRunBusy] = useState(false);
  const runInputs = useRef<Record<string, string>>({});

  const loadList = useCallback(async () => setList((await api("/api/procedures")).items), []);
  useEffect(() => {
    loadList();
  }, [loadList]);

  const create = async () => {
    if (!name.trim()) return alert("업무명을 입력하세요");
    const body = { name, description: desc, input_fields: fields.filter((f) => f.key), instruction, force_new: false };
    const res = await api("/api/procedures", { method: "POST", body: JSON.stringify(body) });
    if (res.mode === "similar") {
      setCreateMsg(res);
    } else finish(res);
  };
  const resolve = async (action: string, pid: number) => {
    const res = await api("/api/procedures/resolve", {
      method: "POST",
      body: JSON.stringify({ pending: createMsg.pending, action, procedure_id: pid || 0 }),
    });
    finish(res);
  };
  const finish = (res: any) => {
    setCreateMsg(
      res.mode === "created"
        ? { done: `업무 #${res.procedure.id} 준비됨${res.note ? " · " + res.note : ""}` }
        : { error: res.message },
    );
    loadList();
    bump();
  };

  const openProc = async (id: number) => {
    const d = await api(`/api/procedures/${id}`);
    runInputs.current = {};
    setRunOut(null);
    setOpen(d);
  };
  const run = async () => {
    setRunBusy(true);
    try {
      const r = await api(`/api/procedures/${open.procedure.id}/run`, {
        method: "POST",
        body: JSON.stringify({ inputs: runInputs.current }),
      });
      setRunOut(r);
      if (r.mode === "done") {
        openProc(open.procedure.id);
        bump();
      }
    } finally {
      setRunBusy(false);
    }
  };

  return (
    <section>
      <div className="grid2">
        <div className="card">
          <h3>업무 정의</h3>
          <label>업무명</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예) 주간 보고서 초안 작성" />
          <label>설명</label>
          <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="이 업무가 하는 일" />
          <label>입력 필드</label>
          {fields.map((f, i) => (
            <div className="field-row" key={i}>
              <input
                type="text"
                placeholder="key"
                value={f.key}
                onChange={(e) => setFields((x) => x.map((v, j) => (j === i ? { ...v, key: e.target.value } : v)))}
              />
              <input
                type="text"
                placeholder="라벨"
                value={f.label}
                onChange={(e) => setFields((x) => x.map((v, j) => (j === i ? { ...v, label: e.target.value } : v)))}
              />
              <label className="chk">
                <input
                  type="checkbox"
                  checked={f.required}
                  onChange={(e) => setFields((x) => x.map((v, j) => (j === i ? { ...v, required: e.target.checked } : v)))}
                />{" "}
                필수
              </label>
              <button className="ghost" onClick={() => setFields((x) => x.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          ))}
          <button className="ghost" onClick={() => setFields((x) => [...x, { key: "", label: "", required: false }])}>
            + 필드 추가
          </button>
          <label>업무 지침 (에이전트 프롬프트)</label>
          <textarea rows={4} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
          <button className="primary" onClick={create}>
            업무 생성
          </button>
          {createMsg?.done && <p className="badge green">{createMsg.done}</p>}
          {createMsg?.error && <p className="badge red">{createMsg.error}</p>}
          {createMsg?.mode === "similar" && (
            <div className="card">
              <p>
                <b>{createMsg.message}</b>
              </p>
              {createMsg.candidates.map((c: any) => (
                <div className="cand" key={c.id} style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>
                    {c.name} <span className="meta">유사도 {(+c.score).toFixed(3)}</span>
                  </span>
                  <span>
                    <button onClick={() => resolve("use", c.id)}>use</button>{" "}
                    <button className="danger" onClick={() => resolve("chg", c.id)}>
                      chg
                    </button>
                  </span>
                </div>
              ))}
              <button className="primary" onClick={() => resolve("new", 0)}>
                전혀 새로 만들기 (new)
              </button>
            </div>
          )}
        </div>
        <div className="card">
          <h3>업무 목록</h3>
          {list.length ? (
            list.map((p) => (
              <div className="list-item" key={p.id} onClick={() => openProc(p.id)}>
                <h4>
                  {p.name} <span className="badge blue">v{p.version}</span>
                </h4>
                <div className="meta">
                  {p.description || ""} · 필드 {(p.input_fields || []).length}개
                </div>
              </div>
            ))
          ) : (
            <p className="muted">정의된 업무가 없습니다.</p>
          )}
        </div>
      </div>

      {open && (
        <div className="card">
          <h3>업무 실행 · {open.procedure.name}</h3>
          <p className="muted">{open.procedure.instruction || "지침 없음"}</p>
          {(open.procedure.input_fields || []).map((f: any) => (
            <div key={f.key}>
              <label>
                {f.label || f.key} {f.required && <span className="badge red">필수</span>}
              </label>
              <input
                placeholder={f.key}
                onChange={(e) => {
                  runInputs.current[f.key] = e.target.value;
                }}
              />
            </div>
          ))}
          <button className="primary" disabled={runBusy} onClick={run}>
            실행
          </button>
          {runBusy && <p className="spinner">TaskAgent 실행 중…</p>}
          {runOut?.mode === "done" && (
            <>
              <pre className="out">{runOut.output}</pre>
              {runOut.used_knowledge?.length > 0 && (
                <p className="muted">참고 지식: {runOut.used_knowledge.map((k: any) => k.topic).join(", ")}</p>
              )}
            </>
          )}
          {runOut?.mode === "error" && <p className="badge red">{runOut.message}</p>}
          <h4>실행 이력 ({open.runs.length})</h4>
          {open.runs.map((r: any) => (
            <div className="cand" key={r.id}>
              <div className="meta">
                #{r.id} · {r.created_at}
              </div>
              <div className="meta">입력: {JSON.stringify(r.inputs)}</div>
              <pre className="out">{(r.output || "").slice(0, 1200)}</pre>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// =============================================================== Errors
function sevBadge(s: string) {
  return <span className={`badge ${({ high: "red", medium: "amber", low: "" } as any)[s] || ""}`}>심각도 {s}</span>;
}
function ErrCard({ e, admin, onReview }: { e: any; admin?: boolean; onReview?: (id: number, d: string, note: string) => void }) {
  const noteRef = useRef<HTMLInputElement>(null);
  return (
    <div className="card">
      <div>
        <span className="badge blue">#{e.id}</span>
        <span className={`badge ${({ pending: "amber", approved: "green", applied: "green", rejected: "red" } as any)[e.status] || ""}`}>
          {e.status}
        </span>
        {sevBadge(e.severity)} <span className="badge">영역: {e.likely_area || "?"}</span>
      </div>
      <p>
        <b>{e.description}</b>
      </p>
      <p className="muted">진단: {e.diagnosis || "-"}</p>
      <p className="muted">수정 방향: {e.suggested_fix || "-"}</p>
      {e.admin_note && <p className="muted">관리자 메모: {e.admin_note}</p>}
      {admin && onReview && (
        <div className="row">
          <input ref={noteRef} placeholder="관리자 메모" />
          <button className="ok" onClick={() => onReview(e.id, "approved", noteRef.current!.value)}>
            승인
          </button>
          <button className="primary" onClick={() => onReview(e.id, "applied", noteRef.current!.value)}>
            적용 완료
          </button>
          <button className="danger" onClick={() => onReview(e.id, "rejected", noteRef.current!.value)}>
            반려
          </button>
        </div>
      )}
    </div>
  );
}

function ErrTab({ bump }: { bump: () => void }) {
  const [desc, setDesc] = useState("");
  const [ctx, setCtx] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [list, setList] = useState<any[]>([]);

  const load = useCallback(async () => setList((await api("/api/errors")).items), []);
  useEffect(() => {
    load();
  }, [load]);

  const submit = async () => {
    if (!desc.trim()) return alert("오류 내용을 입력하세요");
    setBusy(true);
    try {
      const r = await api("/api/errors", { method: "POST", body: JSON.stringify({ description: desc, context: ctx }) });
      setResult(r);
      if (r.mode === "reported") {
        setDesc("");
        setCtx("");
        load();
        bump();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <div className="card">
        <label>오류 내용</label>
        <textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="어떤 동작에서 무엇이 잘못됐는지" />
        <label>상황/화면 (선택)</label>
        <input value={ctx} onChange={(e) => setCtx(e.target.value)} placeholder="예) 질의 탭에서 '변경' 눌렀을 때" />
        <button className="primary" disabled={busy} onClick={submit}>
          신고 접수
        </button>
        <p className="muted">
          접수 시 진단 에이전트가 원인 가설을 붙여 <b>관리자 검토 대기</b>로 등록합니다. 코드는 자동 수정되지 않습니다.
        </p>
      </div>
      {busy && <p className="spinner">진단 에이전트 분석 중…</p>}
      {result?.mode === "reported" && <ErrCard e={result.report} />}
      {result?.mode === "error" && <p className="badge red">{result.message}</p>}
      <div className="card">
        <h3>내 신고 내역</h3>
        {list.length ? list.map((e) => <ErrCard e={e} key={e.id} />) : <p className="muted">없음</p>}
      </div>
    </section>
  );
}

// =============================================================== Admin
function AdminTab({ bump }: { bump: () => void }) {
  const [token, setToken] = useState("");
  const [queue, setQueue] = useState<any>(null);
  const [errFilter, setErrFilter] = useState("pending");
  const [errs, setErrs] = useState<any[]>([]);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    setToken(localStorage.getItem("adminToken") || "");
  }, []);

  const loadErrs = useCallback(async () => {
    try {
      setErrs((await api(`/api/errors?status=${errFilter}`)).items);
    } catch (e: any) {
      setMsg(e.message);
    }
  }, [errFilter]);

  const load = useCallback(async () => {
    if (!localStorage.getItem("adminToken")) {
      setQueue(null);
      return;
    }
    try {
      setQueue(await api("/api/admin/review-queue"));
      loadErrs();
      setMsg("");
    } catch (e: any) {
      setMsg(e.message);
    }
  }, [loadErrs]);

  const save = () => {
    localStorage.setItem("adminToken", token.trim());
    load();
  };

  const kbAction = async (id: number, action: string) => {
    await api(`/api/admin/knowledge/${id}`, { method: "PATCH", body: JSON.stringify({ action }) });
    load();
    bump();
  };
  const kbDelete = async (id: number) => {
    if (!confirm(`지식 #${id} 삭제?`)) return;
    await api(`/api/admin/knowledge/${id}`, { method: "DELETE" });
    load();
    bump();
  };
  const purge = async (kind: string, label: string) => {
    if (!confirm(`${label} 을(를) 모두 영구 삭제할까요?`)) return;
    const r = await api(`/api/admin/knowledge/purge?kind=${kind}`, { method: "POST" });
    setMsg(`${r.count}건 삭제됨`);
    load();
    bump();
  };
  const review = async (id: number, decision: string, note: string) => {
    await api(`/api/admin/errors/${id}/review`, { method: "POST", body: JSON.stringify({ decision, note }) });
    loadErrs();
  };

  return (
    <section>
      <div className="card">
        <div className="row">
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="관리자 토큰 (기본: admin)" />
          <button className="primary" onClick={save}>
            불러오기
          </button>
        </div>
        <p className="muted">토큰은 이 브라우저에만 저장됩니다.</p>
        {msg && <p className="badge amber">{msg}</p>}
      </div>

      <div className="card">
        <h3>지식 검토 큐 (신뢰도 낮음 / 수집 실패)</h3>
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="danger" onClick={() => purge("stub", "수집 실패(stub) 지식")}>
            수집 실패(stub) 일괄 삭제
          </button>
          <button onClick={() => purge("rejected", "반려 지식")}>반려 일괄 삭제</button>
          <button onClick={() => purge("archived", "이전 버전 지식")}>이전 버전 일괄 삭제</button>
        </div>
        {!queue && <p className="muted">토큰을 입력하고 불러오기를 누르세요.</p>}
        {queue &&
          (queue.knowledge.length ? (
            queue.knowledge.map((k: any) => (
              <div className="card" key={k.id}>
                <div>
                  {kBadges(k)} <span className="badge">#{k.id}</span>
                </div>
                <h4>{k.topic}</h4>
                <div className="answer">{(k.content || "").slice(0, 600)}</div>
                <div className="row">
                  <button className="ok" onClick={() => kbAction(k.id, "approve")}>
                    활성화 승인
                  </button>
                  <button onClick={() => kbAction(k.id, "reject")}>반려</button>
                  <button className="danger" onClick={() => kbDelete(k.id)}>
                    삭제
                  </button>
                </div>
              </div>
            ))
          ) : (
            <p className="muted">검토 대기 지식 없음</p>
          ))}
      </div>

      <div className="card">
        <h3>오류 리포트</h3>
        <div className="row">
          <select value={errFilter} onChange={(e) => setErrFilter(e.target.value)}>
            <option value="pending">대기</option>
            <option value="approved">승인</option>
            <option value="applied">적용됨</option>
            <option value="rejected">반려</option>
            <option value="">전체</option>
          </select>
          <button onClick={loadErrs}>새로고침</button>
        </div>
        {errs.length ? errs.map((e) => <ErrCard e={e} admin key={e.id} onReview={review} />) : <p className="muted">없음</p>}
      </div>
    </section>
  );
}

// ================================================================= Page
const TABS = [
  ["ask", "질의"],
  ["kb", "지식베이스"],
  ["proc", "업무"],
  ["err", "오류 신고"],
  ["admin", "관리자"],
] as const;

export default function Page() {
  const [tab, setTab] = useState<string>("ask");
  const [openKbId, setOpenKbId] = useState<number | null>(null);
  const [nonce, setNonce] = useState(0);
  const bump = () => setNonce((n) => n + 1);

  const openKb = (id: number) => {
    setOpenKbId(id);
    setTab("kb");
  };

  return (
    <>
      <header>
        <h1>지식 축적 · 멀티에이전트 시스템</h1>
        <Health nonce={nonce} />
      </header>
      <nav className="tabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </nav>
      <main>
        {tab === "ask" && <AskTab onOpenKb={openKb} bump={bump} />}
        {tab === "kb" && <KbTab openId={openKbId} bump={bump} />}
        {tab === "proc" && <ProcTab bump={bump} />}
        {tab === "err" && <ErrTab bump={bump} />}
        {tab === "admin" && <AdminTab bump={bump} />}
      </main>
    </>
  );
}
