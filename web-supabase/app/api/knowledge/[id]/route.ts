import { NextRequest } from "next/server";
import { json, fail } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const k = await agents.getKnowledge(Number(id));
    if (!k) return fail("지식을 찾을 수 없습니다.", 404);
    return json({ knowledge: k, versions: await agents.knowledgeVersions(k.root_id) });
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
