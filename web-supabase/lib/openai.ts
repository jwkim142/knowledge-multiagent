import OpenAI from "openai";

const MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const EMBED_MODEL = process.env.OPENAI_EMBED_MODEL || "text-embedding-3-small";
export const EMBED_DIM = EMBED_MODEL.includes("large") ? 3072 : 1536;

let _client: OpenAI | null = null;
function client(): OpenAI | null {
  if (_client) return _client;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  _client = new OpenAI({ apiKey });
  return _client;
}

export function llmAvailable(): boolean {
  return !!process.env.OPENAI_API_KEY;
}
export function llmInfo() {
  return {
    available: llmAvailable(),
    provider: "openai",
    model: MODEL,
    embed_model: EMBED_MODEL,
    last_error: llmAvailable() ? null : "OPENAI_API_KEY 미설정 — 스텁 모드",
  };
}

function extractJson(text: string): any {
  const m = text?.match(/\{[\s\S]*\}/);
  if (!m) return {};
  try {
    return JSON.parse(m[0]);
  } catch {
    try {
      return JSON.parse(m[0].replace(/,\s*([}\]])/g, "$1"));
    } catch {
      return {};
    }
  }
}

async function chat(system: string, user: string, maxTokens = 1200): Promise<string> {
  const c = client();
  if (!c) throw new Error("OPENAI_API_KEY 미설정");
  const r = await c.chat.completions.create({
    model: MODEL,
    max_tokens: maxTokens,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  return (r.choices[0]?.message?.content || "").trim();
}

// ------------------------------------------------------------- 임베딩
export async function embed(texts: string[]): Promise<number[][]> {
  const c = client();
  if (!c) {
    // 스텁: 결정적 해시 기반 저품질 벡터 (동일 문자열 매칭용)
    return texts.map((t) => hashVec(t));
  }
  const r = await c.embeddings.create({
    model: EMBED_MODEL,
    input: texts.map((t) => (t || " ").slice(0, 8000)),
  });
  return r.data.map((d) => d.embedding as number[]);
}
export async function embedOne(text: string): Promise<number[]> {
  return (await embed([text]))[0];
}
function hashVec(text: string): number[] {
  const v = new Array(EMBED_DIM).fill(0);
  const s = (text || "").toLowerCase();
  for (let i = 0; i < s.length - 1; i++) {
    const h = (s.charCodeAt(i) * 131 + s.charCodeAt(i + 1)) % EMBED_DIM;
    v[h] += 1;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}

// --------------------------------------------------------- 에이전트 기능
export async function synthesize(question: string, context: string[]): Promise<any> {
  if (!llmAvailable()) {
    return {
      content: `[자동 수집 실패 — 관리자 검토 필요]\n\n질문: ${question}\n\nOPENAI_API_KEY 를 설정하면 수집 에이전트가 내용을 채웁니다.`,
      summary: question.slice(0, 120),
      tags: [],
      confidence: 0.15,
      source: "stub",
    };
  }
  const ctx = context.filter(Boolean).map((c) => `- ${c}`).join("\n") || "(없음)";
  const system =
    "당신은 사내 지식베이스의 '수집 에이전트'입니다. 사용자의 질문에 대해 정확하고 구조화된 한국어 설명을 작성하세요. " +
    "모르면 모른다고 하세요. 반드시 아래 JSON 형식 하나만 출력하세요(코드블록 금지):\n" +
    '{"content": "마크다운 본문", "summary": "1~2문장 요약", "tags": ["키워드", ...], "confidence": 0.0~1.0}';
  const user = `질문:\n${question}\n\n참고 — 기존 지식베이스의 유사 항목(중복/모순 피하기용):\n${ctx}\n\n위 질문에 답하는 지식 항목을 작성하세요.`;
  try {
    const raw = await chat(system, user, 1600);
    const data: any = extractJson(raw);
    if (!data.content) {
      return { content: raw || "(빈 응답)", summary: question.slice(0, 120), tags: [], confidence: 0.4, source: "openai" };
    }
    data.summary = data.summary || question.slice(0, 120);
    data.tags = (Array.isArray(data.tags) ? data.tags : []).map(String).slice(0, 12);
    let conf = Number(data.confidence);
    data.confidence = isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.6;
    data.source = "openai";
    return data;
  } catch (e: any) {
    return {
      content: `[수집 중 오류: ${e.message}]\n\n질문: ${question}`,
      summary: question.slice(0, 120),
      tags: [],
      confidence: 0.15,
      source: "stub",
    };
  }
}

export async function classifyIntent(text: string): Promise<"question" | "task" | "error"> {
  const low = text.toLowerCase();
  const kw = ["오류", "에러", "안돼", "안 돼", "안됨", "버그", "bug", "error", "실패", "깨졌", "이상해", "먹통"];
  if (kw.some((k) => low.includes(k))) return "error";
  if (!llmAvailable()) return "question";
  try {
    const data: any = extractJson(
      await chat(
        '사용자 입력의 의도를 하나로 분류하세요. question(지식 질의) | task(업무 처리) | error(시스템 오류 신고). JSON 한 개만: {"intent": "question|task|error"}',
        text,
        60,
      ),
    );
    return ["question", "task", "error"].includes(data.intent) ? data.intent : "question";
  } catch {
    return "question";
  }
}

export async function diagnoseError(description: string, context: string): Promise<any> {
  if (!llmAvailable()) {
    return { diagnosis: "(LLM 미가동) 관리자가 직접 확인 필요.", suggested_fix: "", likely_area: "unknown", severity: "medium" };
  }
  const system =
    "당신은 이 지식/업무 시스템의 QA 분석가입니다. 사용자가 보고한 오류를 분석해 원인 가설과 수정 방향을 제시하세요. " +
    "코드를 직접 고치지는 않습니다. JSON 하나만: " +
    '{"diagnosis": "...", "suggested_fix": "...", "likely_area": "ask|knowledge|procedure|embedding|llm|ui|db|unknown", "severity": "low|medium|high"}';
  try {
    const data: any = extractJson(await chat(system, `오류 설명:\n${description}\n\n시스템 컨텍스트:\n${context}`, 800));
    data.diagnosis = data.diagnosis || "(분석 실패)";
    data.suggested_fix = data.suggested_fix || "";
    data.likely_area = data.likely_area || "unknown";
    data.severity = ["low", "medium", "high"].includes(data.severity) ? data.severity : "medium";
    return data;
  } catch (e: any) {
    return { diagnosis: `(분석 오류: ${e.message})`, suggested_fix: "", likely_area: "unknown", severity: "medium" };
  }
}

export async function runProcedure(
  name: string,
  instruction: string,
  fields: any[],
  inputs: Record<string, any>,
  kbContext: string,
): Promise<string> {
  const filled = fields.map((f) => `- ${f.label || f.key}: ${inputs[f.key] ?? ""}`).join("\n");
  if (!llmAvailable()) return `[LLM 미가동 — 입력만 기록됨]\n업무: ${name}\n\n입력값:\n${filled}`;
  const system =
    "당신은 정의된 '업무 프로시저'를 실행하는 실무 에이전트입니다. 업무 지침과 입력값, 참고 지식을 사용해 결과물을 한국어로 작성하세요.";
  const user = `업무명: ${name}\n\n업무 지침:\n${instruction || "(지침 없음 — 입력값을 바탕으로 합리적으로 처리)"}\n\n입력값:\n${filled}\n\n참고 지식:\n${kbContext || "(없음)"}\n\n결과물을 작성하세요.`;
  try {
    return (await chat(system, user, 1600)) || "(빈 응답)";
  } catch (e: any) {
    return `[실행 오류: ${e.message}]\n\n입력값:\n${filled}`;
  }
}
