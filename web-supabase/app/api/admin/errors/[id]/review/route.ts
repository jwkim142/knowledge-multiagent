import { NextRequest } from "next/server";
import { json, body, fail, requireAdmin } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = requireAdmin(req);
  if (!admin) return fail("관리자 토큰이 올바르지 않습니다.", 401);
  try {
    const { id } = await params;
    const b = await body(req);
    return json(await agents.reviewError(Number(id), b.decision, b.note || "", admin));
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
