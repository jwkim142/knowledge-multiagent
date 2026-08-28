import { NextRequest } from "next/server";
import { json, fail, requireAdmin } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const admin = requireAdmin(req);
  if (!admin) return fail("관리자 토큰이 올바르지 않습니다.", 401);
  const kind = req.nextUrl.searchParams.get("kind") || "stub";
  return json(await agents.purgeKnowledge(kind, admin));
}
