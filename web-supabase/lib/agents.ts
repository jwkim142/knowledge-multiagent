import { supa, nowIso, audit } from "./supabase";
import * as ai from "./openai";
import { classify, thresholds } from "./similarity";

// ---------------------------------------------------------------- 공통
/** pgvector 는 텍스트 표현 '[a,b,c]' 를 어디서나 받아준다 (insert/RPC 모두 안전). */
function vec(arr: number[]): string {
  return JSON.stringify(arr);
}
function seqRatio(a: string, b: string): number {
  a = a.toLowerCase();
  b = b.toLowerCase();
  if (!a || !b) return 0;
  const setA = new Set(a);
  let inter = 0;
  for (const ch of new Set(b)) if (setA.has(ch)) inter++;
  return (2 * inter) / (new Set(a).size + new Set(b).size);
}

async function logQuery(
  userInput: string,
  intent: string,
  action: string,
  knowledgeId: number | null,
  similarity: number | null,
) {
  await supa().from("query_log").insert({
    user_input: userInput,
    intent,
    action,
    knowledge_id: knowledgeId,
    similarity,
  });
}

function normTags(row: any) {
  if (typeof row.tags === "string") row.tags = row.tags.split(",").filter(Boolean);
  return row;
}

// ---------------------------------------------------------- Retrieval
export async function searchKnowledge(text: string, topK = 5, includeReview = true) {
  const qv = await ai.embedOne(text);
  const { data, error } = await supa().rpc("match_knowledge", {
    query_embedding: vec(qv),
    match_count: topK,
    include_review: includeReview,
  });
  if (error) throw new Error("match_knowledge: " + error.message);
  const matches = (data || []).map((m: any) => ({
    ...m,
    score: Number(m.score),
    lexical: seqRatio(text, m.question || m.topic || ""),
  }));
  return { matches, verdict: classify(matches) };
}

// ------------------------------------------------------- KnowledgeWriter
export async function getKnowledge(id: number) {
  const { data } = await supa().from("knowledge").select("*").eq("id", id).maybeSingle();
  return data ? normTags(data) : null;
}

export async function knowledgeVersions(rootId: number) {
  const { data } = await supa()
    .from("knowledge")
    .select("id,version,status,confidence,source,created_by,created_at")
    .eq("root_id", rootId)
    .order("version");
  return data || [];
}

async function writeKnowledge(
  question: string,
  d: any,
  opts: { createdBy?: string; version?: number; rootId?: number | null; supersedesId?: number | null } = {},
) {
  const { createdBy = "system", version = 1, rootId = null, supersedesId = null } = opts;
  const status = d.source !== "stub" && (d.confidence ?? 0) >= 0.4 ? "active" : "needs_review";
  const embedding = await ai.embedOne(`${question}\n${d.summary || ""}`);
  const ts = nowIso();
  const { data, error } = await supa()
    .from("knowledge")
    .insert({
      topic: question.slice(0, 200),
      question,
      content: d.content,
      summary: d.summary || "",
      tags: (d.tags || []).join(","),
      source: d.source || "openai",
      status,
      confidence: d.confidence ?? 0.6,
      version,
      root_id: rootId,
      supersedes_id: supersedesId,
      created_by: createdBy,
      embedding: vec(embedding),
      created_at: ts,
      updated_at: ts,
    })
    .select("id")
    .single();
  if (error) throw new Error("insert knowledge: " + error.message);
  const id = data.id as number;
  if (rootId == null) await supa().from("knowledge").update({ root_id: id }).eq("id", id);
  await audit("knowledge", id, "create", `v${version} status=${status} src=${d.source}`, createdBy);
  return id;
}

async function collect(question: string) {
  const { matches } = await searchKnowledge(question, 3);
  const context = matches.map((m: any) => `${m.question || ""} => ${m.summary || ""}`);
  return ai.synthesize(question, context);
}

// -------------------------------------------------------- Orchestrator
export async function handleAsk(userInput: string, forceNew = false) {
  userInput = (userInput || "").trim();
  if (!userInput) return { mode: "error", message: "입력이 비어 있습니다." };

  const intent = await ai.classifyIntent(userInput);
  const { matches, verdict } = await searchKnowledge(userInput, 5);
  const bestSim = matches.length ? matches[0].score : null;

  if (intent === "error") {
    await logQuery(userInput, intent, "redirect_error", null, bestSim);
    return {
      mode: "redirect",
      intent,
      message: "오류 신고로 보입니다. '오류 신고' 탭에서 접수하면 진단 후 관리자 검토 대기로 등록됩니다.",
      candidates: matches.slice(0, 3),
    };
  }

  if (!forceNew && verdict === "duplicate") {
    const top = matches[0];
    await logQuery(userInput, intent, "answer_from_kb", top.id, bestSim);
    const k = await getKnowledge(top.id);
    return {
      mode: "answer",
      source: "knowledge_base",
      similarity: Number(top.score.toFixed(4)),
      knowledge: k,
      versions: await knowledgeVersions(k.root_id),
      alternatives: matches.slice(1, 4),
      can_refine: true,
    };
  }

  if (!forceNew && verdict === "similar") {
    await logQuery(userInput, intent, "similar_prompt", matches[0].id, bestSim);
    return {
      mode: "similar",
      message: "유사한 지식이 이미 있습니다. 어떻게 할까요?",
      pending_input: userInput,
      candidates: matches.slice(0, 5),
      actions: ["use", "new", "chg"],
    };
  }

  const d = await collect(userInput);
  const id = await writeKnowledge(userInput, d);
  await logQuery(userInput, intent, "collected_new", id, bestSim);
  const k = await getKnowledge(id);
  return {
    mode: "answer",
    source: "collected",
    similarity: bestSim,
    knowledge: k,
    versions: await knowledgeVersions(k.root_id),
    note:
      "새 지식으로 수집·저장되었습니다." +
      (k.status === "active" ? "" : " (신뢰도 낮음 → 관리자 검토 대기)"),
  };
}

export async function resolveSimilar(userInput: string, action: string, knowledgeId: number) {
  userInput = (userInput || "").trim();
  const base = await getKnowledge(knowledgeId);
  if (!base) return { mode: "error", message: "대상 지식을 찾을 수 없습니다." };

  if (action === "use") {
    await logQuery(userInput, "question", "use_existing", knowledgeId, null);
    return {
      mode: "answer",
      source: "knowledge_base",
      knowledge: base,
      versions: await knowledgeVersions(base.root_id),
      note: "기존 지식을 사용했습니다.",
    };
  }

  if (action === "new") {
    const d = await collect(userInput);
    const id = await writeKnowledge(userInput, d);
    await logQuery(userInput, "question", "new_after_similar", id, null);
    const k = await getKnowledge(id);
    return {
      mode: "answer",
      source: "collected",
      knowledge: k,
      versions: await knowledgeVersions(k.root_id),
      note: "유사 항목과 별개로 새 지식을 만들었습니다.",
    };
  }

  if (action === "chg") {
    const d = await collect(userInput);
    const newId = await writeKnowledge(userInput, d, {
      version: base.version + 1,
      rootId: base.root_id,
      supersedesId: base.id,
    });
    await supa().from("knowledge").update({ status: "archived", updated_at: nowIso() }).eq("id", base.id);
    await audit("knowledge", base.id, "archived", `replaced by #${newId}`, "system");
    await logQuery(userInput, "question", "chg", newId, null);
    const k = await getKnowledge(newId);
    return {
      mode: "answer",
      source: "collected",
      knowledge: k,
      versions: await knowledgeVersions(k.root_id),
      note: `기존 지식 #${base.id} 을 v${k.version} 으로 변경했습니다. (이전 버전 보관됨)`,
    };
  }

  return { mode: "error", message: `알 수 없는 action: ${action}` };
}

// ----------------------------------------------------- 지식베이스 조회
export async function listKnowledge(query = "", status = "", limit = 50) {
  if (query.trim()) {
    const { matches } = await searchKnowledge(query, limit, true);
    let rows = matches.map((m: any) => ({ ...m, score: Number(m.score.toFixed(4)) }));
    if (status) rows = rows.filter((r: any) => r.status === status);
    return rows.map(normTags);
  }
  let q = supa().from("knowledge").select("*").order("updated_at", { ascending: false }).limit(limit);
  q = status ? q.eq("status", status) : q.in("status", ["active", "needs_review"]);
  const { data } = await q;
  return (data || []).map(normTags);
}

// -------------------------------------------------- 업무 프로시저
export async function getProcedure(id: number) {
  const { data } = await supa().from("procedure").select("*").eq("id", id).maybeSingle();
  return data || null;
}
export async function listProcedures() {
  const { data } = await supa()
    .from("procedure")
    .select("*")
    .eq("status", "active")
    .order("updated_at", { ascending: false });
  return data || [];
}

async function writeProcedure(
  name: string,
  description: string,
  inputFields: any[],
  instruction: string,
  opts: { version?: number; rootId?: number | null; supersedesId?: number | null } = {},
) {
  const { version = 1, rootId = null, supersedesId = null } = opts;
  const embedding = await ai.embedOne(`${name}\n${description}`);
  const ts = nowIso();
  const { data, error } = await supa()
    .from("procedure")
    .insert({
      name,
      description,
      input_fields: inputFields,
      instruction,
      status: "active",
      version,
      root_id: rootId,
      supersedes_id: supersedesId,
      embedding: vec(embedding),
      created_at: ts,
      updated_at: ts,
    })
    .select("id")
    .single();
  if (error) throw new Error("insert procedure: " + error.message);
  const id = data.id as number;
  if (rootId == null) await supa().from("procedure").update({ root_id: id }).eq("id", id);
  await audit("procedure", id, "create", `v${version}`, "system");
  return id;
}

export async function createProcedure(
  name: string,
  description: string,
  inputFields: any[],
  instruction: string,
  forceNew = false,
) {
  name = (name || "").trim();
  if (!name) return { mode: "error", message: "업무명을 입력하세요." };
  const qv = await ai.embedOne(`${name}\n${description}`);
  const { data } = await supa().rpc("match_procedures", { query_embedding: vec(qv), match_count: 5 });
  const matches = (data || []).map((m: any) => ({ ...m, score: Number(m.score) }));
  const verdict = classify(matches);
  if (!forceNew && (verdict === "duplicate" || verdict === "similar")) {
    return {
      mode: "similar",
      message: "유사한 업무가 이미 있습니다. 기존 사용 / 새로 만들기(new) / 변경(chg) 중 선택하세요.",
      pending: { name, description, input_fields: inputFields, instruction },
      candidates: matches,
      actions: ["use", "new", "chg"],
    };
  }
  const id = await writeProcedure(name, description, inputFields, instruction);
  return { mode: "created", procedure: await getProcedure(id) };
}

export async function resolveProcedureSimilar(pending: any, action: string, procedureId: number) {
  const base = await getProcedure(procedureId);
  if (action === "use") {
    if (!base) return { mode: "error", message: "대상 업무를 찾을 수 없습니다." };
    return { mode: "created", procedure: base, note: "기존 업무를 사용합니다." };
  }
  if (action === "new") {
    const id = await writeProcedure(pending.name, pending.description || "", pending.input_fields || [], pending.instruction || "");
    return { mode: "created", procedure: await getProcedure(id), note: "새 업무를 만들었습니다." };
  }
  if (action === "chg") {
    if (!base) return { mode: "error", message: "대상 업무를 찾을 수 없습니다." };
    const id = await writeProcedure(
      pending.name,
      pending.description || "",
      pending.input_fields || [],
      pending.instruction || "",
      { version: base.version + 1, rootId: base.root_id, supersedesId: base.id },
    );
    await supa().from("procedure").update({ status: "archived", updated_at: nowIso() }).eq("id", base.id);
    await audit("procedure", base.id, "archived", `replaced by #${id}`, "system");
    return { mode: "created", procedure: await getProcedure(id), note: `업무 #${base.id} 를 v${base.version + 1} 로 변경했습니다.` };
  }
  return { mode: "error", message: `알 수 없는 action: ${action}` };
}

export async function runProcedure(pid: number, inputs: Record<string, any>) {
  const proc = await getProcedure(pid);
  if (!proc) return { mode: "error", message: "업무를 찾을 수 없습니다." };
  const fields: any[] = proc.input_fields || [];
  const missing = fields.filter((f) => f.required && !String(inputs[f.key] ?? "").trim()).map((f) => f.key);
  if (missing.length) return { mode: "error", message: `필수 입력 누락: ${missing.join(", ")}` };

  const kbQuery = proc.name + " " + Object.values(inputs).join(" ");
  const { matches } = await searchKnowledge(kbQuery, 3);
  const parts: string[] = [];
  for (const m of matches) {
    const k = await getKnowledge(m.id);
    if (k) parts.push(`[${k.topic}]\n${(k.content || "").slice(0, 800)}`);
  }
  const output = await ai.runProcedure(proc.name, proc.instruction || "", fields, inputs, parts.join("\n\n"));
  const { data } = await supa()
    .from("procedure_run")
    .insert({ procedure_id: pid, inputs, output })
    .select("id")
    .single();
  await audit("procedure_run", data?.id ?? null, "run", `procedure=${pid}`, "user");
  return { mode: "done", run_id: data?.id, output, used_knowledge: matches };
}

export async function procedureRuns(pid: number, limit = 20) {
  const { data } = await supa()
    .from("procedure_run")
    .select("*")
    .eq("procedure_id", pid)
    .order("created_at", { ascending: false })
    .limit(limit);
  return data || [];
}

// -------------------------------------------- 오류 신고 + 관리자 승인
async function systemContext() {
  const s = supa();
  const counts: Record<string, number> = {};
  for (const t of ["knowledge", "procedure", "error_report", "query_log"]) {
    const { count } = await s.from(t).select("*", { count: "exact", head: true });
    counts[t] = count || 0;
  }
  const { data: recent } = await s
    .from("query_log")
    .select("user_input,intent,action,similarity,created_at")
    .order("id", { ascending: false })
    .limit(8);
  const info = ai.llmInfo();
  const lines = [
    `임베딩: ${info.embed_model} (dim ${ai.EMBED_DIM})`,
    `LLM: ${info.available ? "가동" : "스텁"} model=${info.model}`,
    `레코드 수: ${JSON.stringify(counts)}`,
    "최근 질의:",
  ];
  for (const r of recent || []) {
    lines.push(`  - [${r.intent}/${r.action}] ${(r.user_input || "").slice(0, 60)} (sim=${r.similarity})`);
  }
  return lines.join("\n");
}

export async function reportError(description: string, context = "", reporter = "user") {
  description = (description || "").trim();
  if (!description) return { mode: "error", message: "오류 내용을 입력하세요." };
  const fullCtx = (context.trim() ? context.trim() + "\n\n" : "") + (await systemContext());
  const diag = await ai.diagnoseError(description, fullCtx);
  const { data, error } = await supa()
    .from("error_report")
    .insert({
      reporter,
      description,
      context: fullCtx,
      diagnosis: diag.diagnosis,
      suggested_fix: diag.suggested_fix,
      likely_area: diag.likely_area,
      severity: diag.severity,
      status: "pending",
    })
    .select("*")
    .single();
  if (error) throw new Error("insert error_report: " + error.message);
  await audit("error_report", data.id, "create", `severity=${diag.severity} area=${diag.likely_area}`, reporter);
  return { mode: "reported", report: data };
}

export async function getError(id: number) {
  const { data } = await supa().from("error_report").select("*").eq("id", id).maybeSingle();
  return data || null;
}
export async function listErrors(status = "") {
  let q = supa().from("error_report").select("*").order("id", { ascending: false });
  if (status) q = q.eq("status", status);
  const { data } = await q;
  return data || [];
}
export async function reviewError(id: number, decision: string, note: string, admin = "admin") {
  if (!["approved", "rejected", "applied"].includes(decision))
    return { mode: "error", message: "decision 은 approved|rejected|applied 중 하나여야 합니다." };
  if (!(await getError(id))) return { mode: "error", message: "리포트를 찾을 수 없습니다." };
  await supa()
    .from("error_report")
    .update({ status: decision, admin_note: note, reviewed_by: admin, reviewed_at: nowIso() })
    .eq("id", id);
  await audit("error_report", id, `review:${decision}`, note, admin);
  return { mode: "reviewed", report: await getError(id) };
}

// ------------------------------------------- 관리자 — 지식 검토/삭제
export async function reviewQueue() {
  return {
    knowledge: await listKnowledge("", "needs_review", 100),
    errors_pending: await listErrors("pending"),
  };
}
export async function approveKnowledge(id: number, admin = "admin") {
  if (!(await getKnowledge(id))) return { mode: "error", message: "지식을 찾을 수 없습니다." };
  await supa().from("knowledge").update({ status: "active", updated_at: nowIso() }).eq("id", id);
  await audit("knowledge", id, "approve", "", admin);
  return { mode: "ok", knowledge: await getKnowledge(id) };
}
export async function rejectKnowledge(id: number, admin = "admin") {
  if (!(await getKnowledge(id))) return { mode: "error", message: "지식을 찾을 수 없습니다." };
  await supa().from("knowledge").update({ status: "rejected", updated_at: nowIso() }).eq("id", id);
  await audit("knowledge", id, "reject", "", admin);
  return { mode: "ok", knowledge: await getKnowledge(id) };
}
export async function deleteKnowledge(id: number, admin = "admin", withVersions = false) {
  const k = await getKnowledge(id);
  if (!k) return { mode: "error", message: "지식을 찾을 수 없습니다." };
  let ids = [id];
  if (withVersions) {
    const { data } = await supa().from("knowledge").select("id").eq("root_id", k.root_id);
    ids = (data || []).map((r: any) => r.id);
  }
  await supa().from("knowledge").delete().in("id", ids);
  await audit("knowledge", id, "delete", `ids=${JSON.stringify(ids)}`, admin);
  return { mode: "ok", deleted: ids };
}
export async function purgeKnowledge(kind = "stub", admin = "admin") {
  const s = supa();
  let q = s.from("knowledge").select("id");
  if (kind === "stub") q = q.eq("source", "stub");
  else if (kind === "rejected") q = q.eq("status", "rejected");
  else if (kind === "archived") q = q.eq("status", "archived");
  else return { mode: "error", message: "kind 는 stub|rejected|archived" };
  const { data } = await q;
  const ids = (data || []).map((r: any) => r.id);
  if (ids.length) await s.from("knowledge").delete().in("id", ids);
  await audit("knowledge", null, `purge:${kind}`, `count=${ids.length}`, admin);
  return { mode: "ok", deleted: ids, count: ids.length };
}

// ------------------------------------------------------------- health
export async function health() {
  const s = supa();
  const counts: Record<string, number> = {};
  let dbOk = true;
  for (const t of ["knowledge", "procedure", "procedure_run", "error_report", "query_log"]) {
    try {
      const { count } = await s.from(t).select("*", { count: "exact", head: true });
      counts[t] = count || 0;
    } catch {
      dbOk = false;
      counts[t] = -1;
    }
  }
  return {
    llm: ai.llmInfo(),
    embedder: { name: `openai:${ai.llmInfo().embed_model}`, dim: ai.EMBED_DIM, kind: "neural", thresholds: thresholds() },
    db: { ok: dbOk },
    counts,
  };
}
