import { NextRequest } from "next/server";
import { json, body, fail } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    return json({ items: await agents.listErrors(req.nextUrl.searchParams.get("status") || "") });
  } catch (e: any) {
    return fail(e.message, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    const b = await body(req);
    return json(await agents.reportError(b.description, b.context || "", b.reporter || "user"));
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
