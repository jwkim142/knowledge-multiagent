import { NextRequest } from "next/server";
import { json, body, fail } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const b = await body(req);
    return json(await agents.runProcedure(Number(id), b.inputs || {}));
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
