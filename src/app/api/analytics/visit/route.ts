import { NextRequest, NextResponse } from "next/server";
import {
  ANALYTICS_NO_STORE_HEADERS,
  recordVisitSafely,
} from "@/lib/analytics";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(request: NextRequest) {
  await recordVisitSafely(request);
  return NextResponse.json(
    { ok: true },
    {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    }
  );
}
