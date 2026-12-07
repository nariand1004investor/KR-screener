import { NextRequest, NextResponse } from "next/server";
import {
  buildQuotaHeaders,
  DAILY_DOWNLOAD_LIMIT,
  getDownloadQuota,
  getKstQuotaWindow,
  NO_STORE_CACHE_CONTROL,
} from "@/lib/rate-limit/download-quota";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE_HEADERS = {
  "Cache-Control": NO_STORE_CACHE_CONTROL,
  Pragma: "no-cache",
  Expires: "0",
};

export async function GET(request: NextRequest) {
  try {
    const quota = await getDownloadQuota(request);
    return NextResponse.json(
      {
        limit: quota.limit,
        used: Math.min(quota.used, quota.limit),
        remaining: quota.remaining,
        resetAt: quota.resetAt,
      },
      {
        status: 200,
        headers: buildQuotaHeaders(quota),
      }
    );
  } catch {
    // Even if quota backend/cookie parsing throws unexpectedly, never return a lockable 0/0 or cacheable error.
    const window = getKstQuotaWindow();
    return NextResponse.json(
      {
        limit: DAILY_DOWNLOAD_LIMIT,
        used: 0,
        remaining: DAILY_DOWNLOAD_LIMIT,
        resetAt: window.resetAt,
        recovered: true,
      },
      {
        status: 200,
        headers: NO_STORE_HEADERS,
      }
    );
  }
}
