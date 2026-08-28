"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function toast(msg) {
  let t = $(".toast");
  if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2600);
}

async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  const token = localStorage.getItem("adminToken");
  if (token) headers["X-Admin-Token"] = token;
  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.message || `HTTP ${res.status}`);
  return data;
}

// ---- tabs ----------------------------------------------------------------
$$(".tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    $$(".tabs button").forEach((x) => x.classList.remove("active"));
    $$(".tab").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    $("#tab-" + b.dataset.tab).classList.add("active");
    if (b.dataset.tab === "kb") loadKb();
    if (b.dataset.tab === "proc") loadProcs();
    if (b.dataset.tab === "err") loadMyErrors();
    if (b.dataset.tab === "admin") loadAdmin();
  })
);

// ---- health ------------------------------------------------------------
async function health() {
  try {
    const h = await api("/api/health");
    $("#health").innerHTML =
      `LLM <b>${h.llm.available ? "가동" : "스텁"}</b> ${esc(h.llm.provider || "")}/${esc(h.llm.model)} · ` +
      `임베딩 <b>${esc(h.embedder.name)}</b> d${h.embedder.dim} · ` +
      `지식 <b>${h.counts.knowledge}</b> · 업무 <b>${h.counts.procedure}</b> · 오류 <b>${h.counts.error_report}</b>` +
      (h.llm.last_error ? ` · <span title="${esc(h.llm.last_error)}">⚠</span>` : "");
  } catch (e) { $("#health").textContent = "상태 조회 실패: " + e.message; }
}

// ---- 질의 -------------------------------------------------------------
function kBadges(k) {
  const s = { active: "green", needs_review: "amber", archived: "", rejected: "red" }[k.status] || "";
  return `<span class="badge ${s}">${esc(k.status)}</span>` +
    `<span class="badge blue">v${k.version}</span>` +
    `<span class="badge">${esc(k.source || "")}</span>` +
    `<span class="badge">신뢰도 ${(k.confidence ?? 0).toFixed(2)}</span>` +
    (k.tags && k.tags.length ? `<span class="badge">${k.tags.map(esc).join(", ")}</span>` : "");
}

function renderAnswer(box, r) {
  const k = r.knowledge;
  let html = `<div class="card"><div>${kBadges(k)}`;
  if (r.similarity != null) html += `<span class="badge blue">유사도 ${(+r.similarity).toFixed(3)}</span>`;
  html += `</div><h3>${esc(k.topic)}</h3><div class="answer">${esc(k.content)}</div>`;
  if (r.note) html += `<p class="muted">${esc(r.note)}</p>`;
  if (r.versions && r.versions.length > 1) {
    html += `<p class="muted">버전 이력: ` +
      r.versions.map((v) => `#${v.id} v${v.version}(${v.status})`).join(" → ") + `</p>`;
  }
  if (r.alternatives && r.alternatives.length) {
    html += `<label>관련 지식</label>` + r.alternatives.map((a) =>
      `<div class="cand"><span>${esc(a.topic)} <span class="meta">(유사도 ${(+a.score).toFixed(3)})</span></span>
       <button data-open-kb="${a.id}">열기</button></div>`).join("");
  }
  html += `</div>`;
  box.innerHTML = html;
  $$("[data-open-kb]", box).forEach((b) => b.addEventListener("click", () => openKb(+b.dataset.openKb)));
}

function renderSimilar(box, r) {
  let sel = r.candidates.length ? r.candidates[0].id : null;
  box.innerHTML = `<div class="card">
    <p><b>${esc(r.message)}</b> <span class="muted">— 아래 저장된 내용을 확인하고 선택하세요.</span></p>
    <div id="sim-cands">${r.candidates.map((c, i) => `
      <div class="cand" data-id="${c.id}" style="display:block">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:center">
          <span>${esc(c.topic)}
            <span class="meta">유사도 ${(+c.score).toFixed(3)} · v${c.version} · ${esc(c.status)} · #${c.id}</span>
          </span>
          <button data-pick="${c.id}">${i === 0 ? "선택됨" : "선택"}</button>
        </div>
        <div class="answer" style="margin-top:8px;max-height:220px;overflow:auto">${esc(c.content || c.summary || "(내용 없음)")}</div>
      </div>`).join("")}
    </div>
    <div class="row">
      <button id="sim-use" class="ok">이 내용 사용 (use)</button>
      <button id="sim-new" class="primary">새로 수집 (new)</button>
      <button id="sim-chg" class="danger">선택 항목 갱신 (chg)</button>
    </div>
    <p class="muted">use / chg 는 위에서 항목을 먼저 선택(파란 테두리)하세요. 기본값은 첫 번째 항목.</p>
  </div>`;

  const pick = (id) => {
    sel = id;
    $$("#sim-cands .cand", box).forEach((c) => c.classList.toggle("selected", +c.dataset.id === id));
    $$("[data-pick]", box).forEach((b) => (b.textContent = +b.dataset.pick === id ? "선택됨" : "선택"));
  };
  $$("[data-pick]", box).forEach((b) => b.addEventListener("click", () => pick(+b.dataset.pick)));
  if (sel) pick(sel);

  const go = async (action) => {
    if ((action === "use" || action === "chg") && !sel) return toast("항목을 먼저 선택하세요");
    box.innerHTML = `<p class="spinner">처리 중…</p>`;
    try {
      const res = await api("/api/ask/resolve", {
        method: "POST",
        body: JSON.stringify({ input: r.pending_input, action, knowledge_id: sel || r.candidates[0].id }),
      });
      dispatchAsk(box, res);
      health();
    } catch (e) { box.innerHTML = `<p class="badge red">${esc(e.message)}</p>`; }
  };
  $("#sim-use").addEventListener("click", () => go("use"));
  $("#sim-new").addEventListener("click", () => go("new"));
  $("#sim-chg").addEventListener("click", () => go("chg"));
}

function dispatchAsk(box, r) {
  if (r.mode === "answer") return renderAnswer(box, r);
  if (r.mode === "similar") return renderSimilar(box, r);
  if (r.mode === "redirect")
    return (box.innerHTML = `<div class="card"><p class="badge amber">안내</p><p>${esc(r.message)}</p></div>`);
  box.innerHTML = `<div class="card"><p class="badge red">${esc(r.message || "오류")}</p></div>`;
}

$("#ask-btn").addEventListener("click", async () => {
  const input = $("#ask-input").value.trim();
  if (!input) return toast("내용을 입력하세요");
  const box = $("#ask-result");
  box.innerHTML = `<p class="spinner">에이전트 처리 중…</p>`;
  try {
    const r = await api("/api/ask", {
      method: "POST",
      body: JSON.stringify({ input, force_new: $("#ask-forcenew").checked }),
    });
    dispatchAsk(box, r);
    health();
  } catch (e) { box.innerHTML = `<p class="badge red">${esc(e.message)}</p>`; }
});

// ---- 지식베이스 ---------------------------------------------------
async function loadKb() {
  const q = $("#kb-search").value.trim();
  const st = $("#kb-status").value;
  const { items } = await api(`/api/knowledge?query=${encodeURIComponent(q)}&status=${st}`);
  $("#kb-list").innerHTML = items.length
    ? items.map((k) => `<div class="list-item" data-id="${k.id}">
        <h4>${esc(k.topic)}</h4>
        <div class="meta">${kBadges(k)} ${k.score != null ? "· 유사도 " + (+k.score).toFixed(3) : ""} · ${esc(k.updated_at)}</div>
      </div>`).join("")
    : `<p class="muted">항목이 없습니다.</p>`;
  $$("#kb-list .list-item").forEach((el) => el.addEventListener("click", () => openKb(+el.dataset.id)));
  $("#kb-detail").innerHTML = "";
}
async function openKb(id) {
  const { knowledge: k, versions } = await api(`/api/knowledge/${id}`);
  $("#kb-detail").innerHTML = `<div class="card">
    <div>${kBadges(k)} <span class="badge">#${k.id}</span></div>
    <h3>${esc(k.topic)}</h3>
    <p class="muted">원 질문: ${esc(k.question)}</p>
    <div class="answer">${esc(k.content)}</div>
    <p class="muted">요약: ${esc(k.summary || "-")}</p>
    <p class="muted">버전: ${versions.map((v) => `#${v.id} v${v.version}(${v.status})`).join(" → ")}</p>
    <div class="row">
      <button class="danger" data-del-kb="${k.id}">이 항목 삭제</button>
      ${versions.length > 1 ? `<button class="danger" data-del-kb-all="${k.id}">전체 버전 삭제</button>` : ""}
    </div>
    <p class="muted">삭제는 관리자 토큰이 필요합니다(관리자 탭에서 입력).</p>
  </div>`;
  $$("#kb-detail [data-del-kb]").forEach((b) => b.addEventListener("click", () => deleteKb(+b.dataset.delKb, false)));
  $$("#kb-detail [data-del-kb-all]").forEach((b) => b.addEventListener("click", () => deleteKb(+b.dataset.delKbAll, true)));
  $("#kb-detail").scrollIntoView({ behavior: "smooth", block: "nearest" });
  $$(".tabs button").forEach((x) => x.classList.remove("active"));
  $$(".tab").forEach((x) => x.classList.remove("active"));
  $('.tabs button[data-tab="kb"]').classList.add("active");
  $("#tab-kb").classList.add("active");
}
async function deleteKb(id, all) {
  if (!localStorage.getItem("adminToken")) return toast("관리자 탭에서 토큰을 먼저 입력하세요");
  if (!confirm(`지식 #${id}${all ? " 의 전체 버전" : ""} 을(를) 영구 삭제할까요?`)) return;
  try {
    await api(`/api/admin/knowledge/${id}?with_versions=${all ? "true" : "false"}`, { method: "DELETE" });
    toast("삭제됨");
    $("#kb-detail").innerHTML = "";
    loadKb(); health();
  } catch (e) { toast(e.message); }
}
$("#kb-search-btn").addEventListener("click", loadKb);
$("#kb-search").addEventListener("keydown", (e) => e.key === "Enter" && loadKb());
$("#kb-status").addEventListener("change", loadKb);

// ---- 업무 ----------------------------------------------------------
function addFieldRow(f = {}) {
  const div = document.createElement("div");
  div.className = "field-row";
  div.innerHTML = `
    <input type="text" class="f-key" placeholder="key" value="${esc(f.key || "")}" />
    <input type="text" class="f-label" placeholder="라벨" value="${esc(f.label || "")}" />
    <label class="chk"><input type="checkbox" class="f-req" ${f.required ? "checked" : ""}/> 필수</label>
    <button class="ghost f-del">×</button>`;
  div.querySelector(".f-del").addEventListener("click", () => div.remove());
  $("#p-fields").appendChild(div);
}
function collectFields() {
  return $$("#p-fields .field-row").map((r) => ({
    key: r.querySelector(".f-key").value.trim(),
    label: r.querySelector(".f-label").value.trim(),
    required: r.querySelector(".f-req").checked,
  })).filter((f) => f.key);
}
$("#p-addfield").addEventListener("click", () => addFieldRow());

$("#p-create").addEventListener("click", async () => {
  const body = {
    name: $("#p-name").value.trim(),
    description: $("#p-desc").value.trim(),
    input_fields: collectFields(),
    instruction: $("#p-instruction").value.trim(),
    force_new: false,
  };
  if (!body.name) return toast("업무명을 입력하세요");
  const out = $("#p-create-result");
  out.innerHTML = `<p class="spinner">확인 중…</p>`;
  try {
    let res = await api("/api/procedures", { method: "POST", body: JSON.stringify(body) });
    if (res.mode === "similar") {
      out.innerHTML = `<div class="card"><p><b>${esc(res.message)}</b></p>` +
        res.candidates.map((c) => `<div class="cand"><span>${esc(c.name)} <span class="meta">유사도 ${(+c.score).toFixed(3)}</span></span>
          <span><button data-a="use" data-id="${c.id}">use</button>
          <button data-a="chg" data-id="${c.id}" class="danger">chg</button></span></div>`).join("") +
        `<div class="row"><button data-a="new" class="primary">전혀 새로 만들기 (new)</button></div></div>`;
      $$("#p-create-result [data-a]").forEach((b) => b.addEventListener("click", async () => {
        const r2 = await api("/api/procedures/resolve", {
          method: "POST",
          body: JSON.stringify({ pending: res.pending, action: b.dataset.a, procedure_id: +(b.dataset.id || 0) }),
        });
        finishProcCreate(r2);
      }));
      return;
    }
    finishProcCreate(res);
  } catch (e) { out.innerHTML = `<p class="badge red">${esc(e.message)}</p>`; }
});
function finishProcCreate(res) {
  if (res.mode === "created") {
    $("#p-create-result").innerHTML = `<p class="badge green">업무 #${res.procedure.id} 준비됨${res.note ? " · " + esc(res.note) : ""}</p>`;
    loadProcs();
    health();
  } else {
    $("#p-create-result").innerHTML = `<p class="badge red">${esc(res.message || "실패")}</p>`;
  }
}

async function loadProcs() {
  const { items } = await api("/api/procedures");
  $("#p-list").innerHTML = items.length
    ? items.map((p) => `<div class="list-item" data-id="${p.id}">
        <h4>${esc(p.name)} <span class="badge blue">v${p.version}</span></h4>
        <div class="meta">${esc(p.description || "")} · 필드 ${p.input_fields.length}개</div>
      </div>`).join("")
    : `<p class="muted">정의된 업무가 없습니다.</p>`;
  $$("#p-list .list-item").forEach((el) => el.addEventListener("click", () => openProc(+el.dataset.id)));
}

async function openProc(id) {
  const { procedure: p, runs } = await api(`/api/procedures/${id}`);
  const fields = p.input_fields.map((f) => `
    <label>${esc(f.label || f.key)} ${f.required ? '<span class="badge red">필수</span>' : ""}</label>
    <input class="run-f" data-key="${esc(f.key)}" placeholder="${esc(f.key)}" />`).join("");
  $("#p-run").innerHTML = `<div class="card">
    <h3>업무 실행 · ${esc(p.name)}</h3>
    <p class="muted">${esc(p.instruction || "지침 없음")}</p>
    ${fields || '<p class="muted">입력 필드 없음</p>'}
    <button id="run-go" class="primary">실행</button>
    <div id="run-out"></div>
    <h4>실행 이력 (${runs.length})</h4>
    <div id="run-hist">${runs.map(runRow).join("") || '<p class="muted">없음</p>'}</div>
  </div>`;
  $("#run-go").addEventListener("click", async () => {
    const inputs = {};
    $$("#p-run .run-f").forEach((i) => (inputs[i.dataset.key] = i.value));
    $("#run-out").innerHTML = `<p class="spinner">TaskAgent 실행 중…</p>`;
    try {
      const r = await api(`/api/procedures/${id}/run`, { method: "POST", body: JSON.stringify({ inputs }) });
      if (r.mode === "done") {
        $("#run-out").innerHTML = `<pre class="out">${esc(r.output)}</pre>` +
          (r.used_knowledge?.length ? `<p class="muted">참고 지식: ${r.used_knowledge.map((k) => esc(k.topic)).join(", ")}</p>` : "");
        openProc(id);
        health();
      } else $("#run-out").innerHTML = `<p class="badge red">${esc(r.message)}</p>`;
    } catch (e) { $("#run-out").innerHTML = `<p class="badge red">${esc(e.message)}</p>`; }
  });
  $("#p-run").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function runRow(r) {
  return `<div class="cand" style="display:block">
    <div class="meta">#${r.id} · ${esc(r.created_at)}</div>
    <div class="meta">입력: ${esc(JSON.stringify(r.inputs))}</div>
    <pre class="out">${esc((r.output || "").slice(0, 1200))}</pre>
  </div>`;
}

// ---- 오류 신고 --------------------------------------------------------
$("#e-submit").addEventListener("click", async () => {
  const description = $("#e-desc").value.trim();
  if (!description) return toast("오류 내용을 입력하세요");
  const box = $("#e-result");
  box.innerHTML = `<p class="spinner">진단 에이전트 분석 중…</p>`;
  try {
    const r = await api("/api/errors", {
      method: "POST",
      body: JSON.stringify({ description, context: $("#e-ctx").value.trim() }),
    });
    if (r.mode === "reported") {
      const e = r.report;
      box.innerHTML = errCard(e, false);
      $("#e-desc").value = ""; $("#e-ctx").value = "";
      loadMyErrors(); health();
    } else box.innerHTML = `<p class="badge red">${esc(r.message)}</p>`;
  } catch (e) { box.innerHTML = `<p class="badge red">${esc(e.message)}</p>`; }
});
function sevBadge(s) { return `<span class="badge ${{ high: "red", medium: "amber", low: "" }[s] || ""}">심각도 ${esc(s)}</span>`; }
function errCard(e, admin) {
  return `<div class="card">
    <div><span class="badge blue">#${e.id}</span>
      <span class="badge ${{ pending: "amber", approved: "green", applied: "green", rejected: "red" }[e.status] || ""}">${esc(e.status)}</span>
      ${sevBadge(e.severity)} <span class="badge">영역: ${esc(e.likely_area || "?")}</span></div>
    <p><b>${esc(e.description)}</b></p>
    <p class="muted">진단: ${esc(e.diagnosis || "-")}</p>
    <p class="muted">수정 방향: ${esc(e.suggested_fix || "-")}</p>
    ${e.admin_note ? `<p class="muted">관리자 메모: ${esc(e.admin_note)}</p>` : ""}
    ${admin ? `<div class="row">
        <input class="er-note" placeholder="관리자 메모" />
        <button class="ok" data-d="approved" data-id="${e.id}">승인</button>
        <button class="primary" data-d="applied" data-id="${e.id}">적용 완료</button>
        <button class="danger" data-d="rejected" data-id="${e.id}">반려</button>
      </div>` : ""}
  </div>`;
}
async function loadMyErrors() {
  const { items } = await api("/api/errors");
  $("#e-list").innerHTML = items.length ? items.map((e) => errCard(e, false)).join("") : `<p class="muted">없음</p>`;
}

// ---- 관리자 --------------------------------------------------------
$("#admin-token").value = localStorage.getItem("adminToken") || "";
$("#admin-load").addEventListener("click", () => {
  localStorage.setItem("adminToken", $("#admin-token").value.trim());
  loadAdmin();
});
$("#admin-err-refresh").addEventListener("click", loadAdminErrors);
$("#admin-err-filter").addEventListener("change", loadAdminErrors);

async function loadAdmin() {
  if (!localStorage.getItem("adminToken")) { $("#admin-kb").innerHTML = `<p class="muted">토큰을 입력하고 불러오기를 누르세요.</p>`; $("#admin-err").innerHTML = ""; return; }
  try {
    const q = await api("/api/admin/review-queue");
    $("#admin-kb").innerHTML =
      `<div class="row" style="margin-bottom:10px">
        <button class="danger" id="purge-stub">수집 실패(stub) 지식 일괄 삭제</button>
        <button id="purge-rejected">반려 지식 일괄 삭제</button>
        <button id="purge-archived">이전 버전(archived) 일괄 삭제</button>
      </div>` +
      (q.knowledge.length ? q.knowledge.map((k) => `<div class="card">
      <div>${kBadges(k)} <span class="badge">#${k.id}</span></div><h4>${esc(k.topic)}</h4>
      <div class="answer">${esc((k.content || "").slice(0, 600))}</div>
      <div class="row">
        <button class="ok" data-ka="approve" data-id="${k.id}">활성화 승인</button>
        <button data-ka="reject" data-id="${k.id}">반려</button>
        <button class="danger" data-del="${k.id}">삭제</button>
      </div></div>`).join("") : `<p class="muted">검토 대기 지식 없음</p>`);
    $$("#admin-kb [data-ka]").forEach((b) => b.addEventListener("click", async () => {
      await api(`/api/admin/knowledge/${b.dataset.id}/${b.dataset.ka}`, { method: "POST" });
      toast("처리됨"); loadAdmin(); health();
    }));
    $$("#admin-kb [data-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`지식 #${b.dataset.del} 삭제?`)) return;
      await api(`/api/admin/knowledge/${b.dataset.del}`, { method: "DELETE" });
      toast("삭제됨"); loadAdmin(); health();
    }));
    const purge = async (kind, label) => {
      if (!confirm(`${label} 을(를) 모두 영구 삭제할까요?`)) return;
      const r = await api(`/api/admin/knowledge/purge?kind=${kind}`, { method: "POST" });
      toast(`${r.count}건 삭제됨`); loadAdmin(); health();
    };
    $("#purge-stub").addEventListener("click", () => purge("stub", "수집 실패(stub) 지식"));
    $("#purge-rejected").addEventListener("click", () => purge("rejected", "반려 지식"));
    $("#purge-archived").addEventListener("click", () => purge("archived", "이전 버전 지식"));
    loadAdminErrors();
  } catch (e) { $("#admin-kb").innerHTML = `<p class="badge red">${esc(e.message)}</p>`; }
}
async function loadAdminErrors() {
  try {
    const st = $("#admin-err-filter").value;
    const { items } = await api(`/api/errors?status=${st}`);
    $("#admin-err").innerHTML = items.length ? items.map((e) => errCard(e, true)).join("") : `<p class="muted">없음</p>`;
    $$("#admin-err [data-d]").forEach((b) => b.addEventListener("click", async () => {
      const note = b.closest(".row").querySelector(".er-note").value.trim();
      await api(`/api/admin/errors/${b.dataset.id}/review`, {
        method: "POST", body: JSON.stringify({ decision: b.dataset.d, note }),
      });
      toast("검토 반영됨"); loadAdminErrors();
    }));
  } catch (e) { $("#admin-err").innerHTML = `<p class="badge red">${esc(e.message)}</p>`; }
}

// ---- init --------------------------------------------------------------
addFieldRow({ key: "topic", label: "주제", required: true });
health();
