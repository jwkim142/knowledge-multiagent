import { NextRequest } from "next/server";
import { json, fail } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const items = await agents.listKnowledge(
      sp.get("query") || "",
      sp.get("status") || "",
      Number(sp.get("limit") || "50"),
    );
    return json({ items });
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
