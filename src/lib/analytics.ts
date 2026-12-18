import { createHash } from "node:crypto";
import { isAdminRequest } from "@/lib/admin-auth";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import type {
  AdminDateRangeInfo,
  DeviceType,
  StatsRangeKey,
} from "@/types/analytics";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const ADMIN_TICKER_RE = /^[0-9A-Za-z]{6}$/;

export const ANALYTICS_NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

const BOT_UA_RE =
  /bot|crawl|spider|slurp|headless|lighthouse|pingdom|uptime|preview/i;
const INAPP_UA_RE = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line/i;
const MOBILE_UA_RE = /Android|iPhone|iPad|iPod|Mobile/i;
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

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

export function isValidAdminTicker(raw: string): boolean {
  return ADMIN_TICKER_RE.test(raw);
}

export function parseStatsRangeKey(
  raw: string | null | undefined
): StatsRangeKey {
  if (
    raw === "1" ||
    raw === "7" ||
    raw === "30" ||
    raw === "90" ||
    raw === "all"
  ) {
    return raw;
  }
  return "30";
}

export function normalizeDeviceType(
  raw: string | null | undefined
): DeviceType {
  if (raw === "mobile" || raw === "inapp") {
    return raw;
  }
  return "desktop";
}

export function computeStatsDateRange(
  days: StatsRangeKey,
  now: Date = new Date()
): AdminDateRangeInfo {
  if (days === "all") {
    return {
      startDate: null,
      endDate: null,
      prevStartDate: null,
      prevEndDate: null,
    };
  }

  const span = Number(days);
  const endDate = getKstDateString(now);
  const startDate = getKstDateStringOffset(span - 1, now);
  const prevEndDate = getKstDateStringOffset(span, now);
  const prevStartDate = getKstDateStringOffset(span * 2 - 1, now);

  return {
    startDate,
    endDate,
    prevStartDate,
    prevEndDate,
  };
}

export function getDaysExportLabel(days: StatsRangeKey): string {
  return days === "all" ? "all" : `${days}d`;
}

export function listIsoDatesInclusive(
  startDate: string,
  endDate: string
): string[] {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    startMs > endMs
  ) {
    return [endDate];
  }

  const dates: string[] = [];
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    dates.push(new Date(ms).toISOString().slice(0, 10));
  }
  return dates;
}

export function formatKstIsoForCsv(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const kst = new Date(ms + KST_OFFSET_MS);
  const yyyy = kst.getUTCFullYear();
  const mm = pad2(kst.getUTCMonth() + 1);
  const dd = pad2(kst.getUTCDate());
  const hh = pad2(kst.getUTCHours());
  const min = pad2(kst.getUTCMinutes());
  const ss = pad2(kst.getUTCSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}

export function escapeCsvCell(
  value: string | number | null | undefined
): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = String(value);
  if (typeof value === "string" && CSV_FORMULA_PREFIX_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsvContent(
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>
): string {
  const lines = [
    headers.map((h) => escapeCsvCell(h)).join(","),
    ...rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(",")),
  ];
  return `\uFEFF${lines.join("\r\n")}`;
}

export function createCsvResponse(
  csvContent: string,
  filename: string
): Response {
  const safeFilename = filename.replace(/[^0-9A-Za-z._-]/g, "_");
  return new Response(csvContent, {
    status: 200,
    headers: {
      ...ANALYTICS_NO_STORE_HEADERS,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
    },
  });
}

export function sanitizePostgrestSearchTerm(raw: string): string {
  return raw.trim().replace(/[,()%*\\"]/g, "");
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
