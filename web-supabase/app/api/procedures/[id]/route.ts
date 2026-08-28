import { NextRequest } from "next/server";
import { json, fail } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const p = await agents.getProcedure(Number(id));
    if (!p) return fail("업무를 찾을 수 없습니다.", 404);
    return json({ procedure: p, runs: await agents.procedureRuns(Number(id)) });
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
