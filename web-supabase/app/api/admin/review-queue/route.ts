import { NextRequest } from "next/server";
import { json, fail, requireAdmin } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!requireAdmin(req)) return fail("관리자 토큰이 올바르지 않습니다.", 401);
  try {
    return json(await agents.reviewQueue());
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
