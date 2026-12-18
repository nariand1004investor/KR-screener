import { NextRequest, NextResponse } from "next/server";
import { isAdminRequest } from "@/lib/admin-auth";
import {
  ANALYTICS_NO_STORE_HEADERS,
  computeStatsDateRange,
  getKstDateString,
  getKstDateStringOffset,
  isValidAdminTicker,
  listIsoDatesInclusive,
  normalizeDeviceType,
  parseStatsRangeKey,
} from "@/lib/analytics";
import {
  getSupabaseAdmin,
  isSupabaseTableMissingError,
} from "@/lib/supabase-admin";
import type {
  AdminStockDetailResponse,
  StockDailyDownloadPoint,
  StockRecentDownloadEvent,
} from "@/types/analytics";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const PAGE_CHUNK_SIZE = 1000;
const MAX_TICKER_EVENTS = 100_000;

interface TickerEventRow {
  id: number;
  created_at: string;
  stat_date: string;
  ticker: string;
  corp_code: string | null;
  company_name: string;
  visitor_hash: string | null;
  device_type: string | null;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ ticker: string }> }
) {
  if (!isAdminRequest(request)) {
    return NextResponse.json(
      { error: "관리자 인증이 필요합니다." },
      { status: 401, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const { ticker: rawTicker } = await context.params;
  const trimmedTicker = (rawTicker ?? "").trim();
  if (!isValidAdminTicker(trimmedTicker)) {
    return NextResponse.json(
      { error: "유효한 6자리 종목코드가 아닙니다." },
      { status: 400, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const ticker = trimmedTicker.toUpperCase();
  const days = parseStatsRangeKey(request.nextUrl.searchParams.get("days"));
  const range = computeStatsDateRange(days);
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const payload: AdminStockDetailResponse = {
      configured: false,
      setupRequired: true,
      days,
      range,
      message:
        "SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY 환경 변수가 설정되지 않았습니다.",
      ticker,
      companyName: ticker,
      corpCode: null,
      downloads: 0,
      dailyUniqueDownloaders: 0,
      activeDays: 0,
      sharePct: 0,
      firstDownloadedAt: null,
      lastDownloadedAt: null,
      deviceTotals: { desktop: 0, mobile: 0, inapp: 0 },
      dailySeries: [],
      recentEvents: [],
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }

  try {
    const events: TickerEventRow[] = [];
    for (let offset = 0; offset < MAX_TICKER_EVENTS; offset += PAGE_CHUNK_SIZE) {
      let query = supabase
        .from("kr_download_events")
        .select(
          "id, created_at, stat_date, ticker, corp_code, company_name, visitor_hash, device_type"
        )
        .eq("ticker", ticker)
        .order("id", { ascending: true })
        .range(offset, offset + PAGE_CHUNK_SIZE - 1);

      if (range.startDate) query = query.gte("stat_date", range.startDate);
      if (range.endDate) query = query.lte("stat_date", range.endDate);

      const { data, error } = await query;
      if (error) {
        throw error;
      }

      const batch = (data ?? []) as TickerEventRow[];
      events.push(...batch);
      if (batch.length < PAGE_CHUNK_SIZE) {
        break;
      }
    }

    let totalPeriodQuery = supabase
      .from("kr_download_events")
      .select("id", { count: "exact", head: true });
    if (range.startDate) {
      totalPeriodQuery = totalPeriodQuery.gte("stat_date", range.startDate);
    }
    if (range.endDate) {
      totalPeriodQuery = totalPeriodQuery.lte("stat_date", range.endDate);
    }
    const { count: totalPeriodCount, error: totalCountError } =
      await totalPeriodQuery;
    if (totalCountError) {
      throw totalCountError;
    }

    let companyName = ticker;
    let corpCode: string | null = null;

    if (events.length === 0) {
      const { data: metaRows } = await supabase
        .from("kr_download_events")
        .select("company_name, corp_code")
        .eq("ticker", ticker)
        .order("created_at", { ascending: false })
        .limit(1);

      const latestMeta = metaRows?.[0] as
        | { company_name?: string; corp_code?: string | null }
        | undefined;
      if (latestMeta?.company_name) {
        companyName = latestMeta.company_name;
      }
      if (latestMeta?.corp_code) {
        corpCode = latestMeta.corp_code;
      }
    }

    const uniqueKeys = new Set<string>();
    const activeDayCounts = new Map<string, number>();
    const deviceTotals = { desktop: 0, mobile: 0, inapp: 0 };
    let firstDownloadedAt: string | null = null;
    let lastDownloadedAt: string | null = null;
    let latestNameAt = "";
    let latestNameId = -1;
    let latestCorpAt = "";
    let latestCorpId = -1;
    let earliestStatDate: string | null = null;

    for (const ev of events) {
      uniqueKeys.add(`${ev.stat_date}:${ev.visitor_hash ?? `anon-${ev.id}`}`);
      activeDayCounts.set(
        ev.stat_date,
        (activeDayCounts.get(ev.stat_date) ?? 0) + 1
      );

      if (!earliestStatDate || ev.stat_date < earliestStatDate) {
        earliestStatDate = ev.stat_date;
      }

      const device = normalizeDeviceType(ev.device_type);
      deviceTotals[device] += 1;

      if (!firstDownloadedAt || ev.created_at < firstDownloadedAt) {
        firstDownloadedAt = ev.created_at;
      }
      if (!lastDownloadedAt || ev.created_at > lastDownloadedAt) {
        lastDownloadedAt = ev.created_at;
      }

      if (
        ev.company_name &&
        (ev.created_at > latestNameAt ||
          (ev.created_at === latestNameAt && ev.id > latestNameId))
      ) {
        companyName = ev.company_name;
        latestNameAt = ev.created_at;
        latestNameId = ev.id;
      }

      if (
        ev.corp_code &&
        (ev.created_at > latestCorpAt ||
          (ev.created_at === latestCorpAt && ev.id > latestCorpId))
      ) {
        corpCode = ev.corp_code;
        latestCorpAt = ev.created_at;
        latestCorpId = ev.id;
      }
    }

    const todayKst = getKstDateString();
    let seriesStart = range.startDate;
    const seriesEnd = range.endDate ?? todayKst;
    if (!seriesStart) {
      const floor90 = getKstDateStringOffset(89);
      if (earliestStatDate) {
        seriesStart = earliestStatDate > floor90 ? earliestStatDate : floor90;
      } else {
        seriesStart = getKstDateStringOffset(29);
      }
    }

    const seriesDates = listIsoDatesInclusive(
      seriesStart <= seriesEnd ? seriesStart : seriesEnd,
      seriesEnd
    );

    const dailySeries: StockDailyDownloadPoint[] = seriesDates.map((date) => ({
      date,
      downloads: activeDayCounts.get(date) ?? 0,
    }));

    const recentEvents: StockRecentDownloadEvent[] = [...events]
      .sort((a, b) => {
        if (b.created_at !== a.created_at) {
          return b.created_at.localeCompare(a.created_at);
        }
        return b.id - a.id;
      })
      .slice(0, 20)
      .map((ev) => ({
        id: ev.id,
        createdAt: ev.created_at,
        statDate: ev.stat_date,
        deviceType: normalizeDeviceType(ev.device_type),
      }));

    const downloads = events.length;
    const totalAll = totalPeriodCount ?? 0;
    const sharePct =
      totalAll > 0 ? Number(((downloads / totalAll) * 100).toFixed(1)) : 0;

    const payload: AdminStockDetailResponse = {
      configured: true,
      setupRequired: false,
      days,
      range,
      ticker,
      companyName,
      corpCode,
      downloads,
      dailyUniqueDownloaders: uniqueKeys.size,
      activeDays: activeDayCounts.size,
      sharePct,
      firstDownloadedAt,
      lastDownloadedAt,
      deviceTotals,
      dailySeries,
      recentEvents,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    const setupRequired = isSupabaseTableMissingError(error);
    const payload: AdminStockDetailResponse = {
      configured: false,
      setupRequired,
      days,
      range,
      message: setupRequired
        ? "Supabase에 kr_download_events 테이블이 아직 생성되지 않았습니다."
        : error instanceof Error
        ? error.message
        : "종목 상세 통계 조회에 실패했습니다.",
      ticker,
      companyName: ticker,
      corpCode: null,
      downloads: 0,
      dailyUniqueDownloaders: 0,
      activeDays: 0,
      sharePct: 0,
      firstDownloadedAt: null,
      lastDownloadedAt: null,
      deviceTotals: { desktop: 0, mobile: 0, inapp: 0 },
      dailySeries: [],
      recentEvents: [],
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }
}
