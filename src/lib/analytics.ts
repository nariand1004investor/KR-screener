import { createHash } from "node:crypto";
import { isAdminRequest } from "@/lib/admin-auth";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import type { DeviceType } from "@/types/analytics";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const ANALYTICS_NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

const BOT_UA_RE =
  /bot|crawl|spider|slurp|headless|lighthouse|pingdom|uptime|preview/i;
const INAPP_UA_RE = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line/i;
const MOBILE_UA_RE = /Android|iPhone|iPad|iPod|Mobile/i;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function getKstDateString(now: Date = new Date()): string {
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const year = kst.getUTCFullYear();
  const month = pad2(kst.getUTCMonth() + 1);
  const day = pad2(kst.getUTCDate());
  return `${year}-${month}-${day}`;
}

export function getKstDateStringOffset(
  daysAgo: number,
  now: Date = new Date()
): string {
  return getKstDateString(new Date(now.getTime() - daysAgo * DAY_MS));
}

export function extractFirstClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) return firstIp;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  return "unknown";
}

export function isBotUserAgent(userAgent: string): boolean {
  return BOT_UA_RE.test(userAgent);
}

export function detectDeviceType(userAgent: string): DeviceType {
  if (INAPP_UA_RE.test(userAgent)) {
    return "inapp";
  }
  if (MOBILE_UA_RE.test(userAgent)) {
    return "mobile";
  }
  return "desktop";
}

export function computeVisitorHash(request: Request, statDate: string): string {
  const firstIp = extractFirstClientIp(request);
  const ua = request.headers.get("user-agent") ?? "";
  const salt =
    process.env.RATE_LIMIT_SECRET?.trim() ||
    process.env.ADMIN_SECRET?.trim() ||
    "kr-screener-fallback";
  return createHash("sha256")
    .update(`${firstIp}|${ua}|${statDate}|${salt}`, "utf8")
    .digest("hex");
}

export async function recordVisitSafely(request: Request): Promise<void> {
  try {
    const ua = request.headers.get("user-agent") ?? "";
    if (isBotUserAgent(ua) || isAdminRequest(request)) {
      return;
    }

    const supabase = getSupabaseAdmin();
    if (!supabase) {
      return;
    }

    const statDate = getKstDateString();
    const visitorHash = computeVisitorHash(request, statDate);

    await supabase.rpc("kr_record_visit", {
      p_stat_date: statDate,
      p_visitor_hash: visitorHash,
    });
  } catch {
    // Analytics must never interrupt normal application responses.
  }
}

export async function recordDownloadSafely(
  request: Request,
  meta: {
    ticker: string;
    corpCode?: string | null;
    companyName: string;
  }
): Promise<void> {
  try {
    if (isAdminRequest(request)) {
      return;
    }

    const supabase = getSupabaseAdmin();
    if (!supabase) {
      return;
    }

    const ua = request.headers.get("user-agent") ?? "";
    const statDate = getKstDateString();
    const visitorHash = computeVisitorHash(request, statDate);
    const deviceType = detectDeviceType(ua);

    await supabase.rpc("kr_record_download", {
      p_stat_date: statDate,
      p_ticker: meta.ticker,
      p_corp_code: meta.corpCode ?? null,
      p_company_name: meta.companyName,
      p_visitor_hash: visitorHash,
      p_device_type: deviceType,
    });
  } catch {
    // Analytics must never interrupt Excel download responses.
  }
}
