import { createClient, SupabaseClient } from "@supabase/supabase-js";

let _client: SupabaseClient | null = null;

/** 서버 전용 Supabase 클라이언트 (service_role — RLS 우회). */
export function supa(): SupabaseClient {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.");
  }
  _client = createClient(url, key, { auth: { persistSession: false } });
  return _client;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function audit(
  entity: string,
  entityId: number | null,
  action: string,
  detail = "",
  actor = "system",
): Promise<void> {
  try {
    await supa().from("audit_log").insert({ entity, entity_id: entityId, action, detail, actor });
  } catch {
    /* 감사 로그 실패는 무시 */
  }
}
