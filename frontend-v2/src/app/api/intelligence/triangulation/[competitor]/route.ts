import { NextRequest, NextResponse } from "next/server";
import { getProxyAuthHeaders } from "@/lib/batch2Proxy";

const BACKEND_BASE = (
  process.env.BACKEND_API_URL ||
  process.env.NEXT_PUBLIC_API_BASE_URL ||
  "http://127.0.0.1:8000"
).replace(/\/+$/, "");

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ competitor: string }> }
) {
  const { competitor } = await context.params;
  const authHeaders = getProxyAuthHeaders(req);
  const targetUrl = new URL(
    `/api/intelligence/triangulation/${encodeURIComponent(competitor)}`,
    BACKEND_BASE
  );

  try {
    const res = await fetch(targetUrl.toString(), {
      method: "GET",
      headers: authHeaders,
      cache: "no-store",
    });
    const text = await res.text();
    try {
      return NextResponse.json(JSON.parse(text), { status: res.status });
    } catch {
      return new NextResponse(text, { status: res.status });
    }
  } catch (err: any) {
    return NextResponse.json(
      { error: `Backend proxy connection failed: ${err.message}` },
      { status: 502 }
    );
  }
}
