import { NextRequest, NextResponse } from "next/server";

export function json(data: any, status = 200) {
  return NextResponse.json(data, { status });
}

export function requireAdmin(req: NextRequest): string | null {
  const token = req.headers.get("x-admin-token") || "";
  if (token !== (process.env.ADMIN_TOKEN || "admin")) return null;
  return "admin";
}

export async function body<T = any>(req: NextRequest): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

export function fail(message: string, status = 400) {
  return NextResponse.json({ detail: message, message }, { status });
}
