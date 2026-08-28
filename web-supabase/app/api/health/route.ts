import { json, fail } from "@/lib/http";
import * as agents from "@/lib/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return json(await agents.health());
  } catch (e: any) {
    return fail(e.message, 500);
  }
}
