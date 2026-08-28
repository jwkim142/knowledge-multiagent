import { NextRequest } from "next/server";
import { json, body, fail, requireAdmin } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 승인 / 반려
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = requireAdmin(req);
  if (!admin) return fail("관리자 토큰이 올바르지 않습니다.", 401);
  const { id } = await params;
  const b = await body(req);
  if (b.action === "approve") return json(await agents.approveKnowledge(Number(id), admin));
  if (b.action === "reject") return json(await agents.rejectKnowledge(Number(id), admin));
  return fail("action 은 approve|reject");
}

// 영구 삭제
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = requireAdmin(req);
  if (!admin) return fail("관리자 토큰이 올바르지 않습니다.", 401);
  const { id } = await params;
  const withVersions = req.nextUrl.searchParams.get("with_versions") === "true";
  return json(await agents.deleteKnowledge(Number(id), admin, withVersions));
}
