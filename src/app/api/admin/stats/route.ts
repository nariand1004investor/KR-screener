import { NextRequest, NextResponse } from "next/server";
import { isAdminRequest } from "@/lib/admin-auth";
import {
  ANALYTICS_NO_STORE_HEADERS,
  getKstDateString,
  getKstDateStringOffset,
} from "@/lib/analytics";
import {
  getSupabaseAdmin,
  isSupabaseTableMissingError,
} from "@/lib/supabase-admin";
import type {
  AdminStatsResponse,
  DailyStatPoint,
  DeviceType,
  RecentDownloadEvent,
  StatsRangeKey,
  TopDownloadedStock,
} from "@/types/analytics";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

interface DailyStatsRow {
  stat_date: string;
  unique_visitors: number | null;
  page_views: number | null;
  downloads: number | null;
}

interface DownloadEventRow {
  id: number;
  created_at: string;
  stat_date: string;
  ticker: string;
  company_name: string;
  device_type: string | null;
}

function parseDaysParam(raw: string | null): StatsRangeKey {
  if (raw === "7" || raw === "30" || raw === "90" || raw === "all") {
    return raw;
  }
  return "30";
}

function normalizeDeviceType(raw: string | null | undefined): DeviceType {
  if (raw === "mobile" || raw === "inapp") {
    return raw;
  }
  return "desktop";
}

function listIsoDatesInclusive(startDate: string, endDate: string): string[] {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return [endDate];
  }

  const dates: string[] = [];
  const dayMs = 24 * 60 * 60 * 1000;
  for (let ms = startMs; ms <= endMs; ms += dayMs) {
    dates.push(new Date(ms).toISOString().slice(0, 10));
  }
  return dates;
}

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) {
    return NextResponse.json(
      { error: "관리자 인증이 필요합니다." },
      { status: 401, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const days = parseDaysParam(request.nextUrl.searchParams.get("days"));
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const payload: AdminStatsResponse = {
      configured: false,
      setupRequired: true,
      days,
      message:
        "SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY 환경 변수가 설정되지 않았습니다.",
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }

  try {
    const todayStr = getKstDateString();

    const { data: dailyRowsRaw, error: dailyError } = await supabase
      .from("kr_daily_stats")
      .select("stat_date, unique_visitors, page_views, downloads")
      .order("stat_date", { ascending: true });

    if (dailyError) {
      const setupRequired = isSupabaseTableMissingError(dailyError);
      const payload: AdminStatsResponse = {
        configured: false,
        setupRequired,
        days,
        message: setupRequired
          ? "Supabase에 kr_daily_stats 테이블이 아직 생성되지 않았습니다. supabase/kr_analytics_setup.sql을 실행해 주세요."
          : `통계 데이터를 조회하지 못했습니다: ${dailyError.message}`,
      };
      return NextResponse.json(payload, {
        status: 200,
        headers: ANALYTICS_NO_STORE_HEADERS,
      });
    }

    const dailyRows = (dailyRowsRaw ?? []) as DailyStatsRow[];
    const byDate = new Map<string, DailyStatPoint>();

    let totalUv = 0;
    let totalPv = 0;
    let totalDl = 0;
    let trackingSince: string | null = null;

    for (const row of dailyRows) {
      if (!row.stat_date) continue;
      const uv = Number(row.unique_visitors ?? 0) || 0;
      const pv = Number(row.page_views ?? 0) || 0;
      const dl = Number(row.downloads ?? 0) || 0;

      if (!trackingSince || row.stat_date < trackingSince) {
        trackingSince = row.stat_date;
      }

      totalUv += uv;
      totalPv += pv;
      totalDl += dl;

      byDate.set(row.stat_date, {
        date: row.stat_date,
        uniqueVisitors: uv,
        pageViews: pv,
        downloads: dl,
      });
    }

    const todayPoint = byDate.get(todayStr) ?? {
      date: todayStr,
      uniqueVisitors: 0,
      pageViews: 0,
      downloads: 0,
    };

    const rangeStartDate =
      days === "all"
        ? trackingSince ?? todayStr
        : getKstDateStringOffset(Number(days) - 1);
    const rangeDates = listIsoDatesInclusive(
      rangeStartDate <= todayStr ? rangeStartDate : todayStr,
      todayStr
    );

    const daily: DailyStatPoint[] = rangeDates.map((dateStr) => {
      return (
        byDate.get(dateStr) ?? {
          date: dateStr,
          uniqueVisitors: 0,
          pageViews: 0,
          downloads: 0,
        }
      );
    });

    let topEventsQuery = supabase
      .from("kr_download_events")
      .select("ticker, company_name, stat_date");

    if (days !== "all") {
      topEventsQuery = topEventsQuery.gte("stat_date", rangeStartDate);
    }

    const [{ data: topEventsRaw, error: topError }, { data: recentRaw, error: recentError }] =
      await Promise.all([
        topEventsQuery.limit(10000),
        supabase
          .from("kr_download_events")
          .select("id, created_at, stat_date, ticker, company_name, device_type")
          .order("created_at", { ascending: false })
          .limit(30),
      ]);

    const firstEventError = topError || recentError;
    if (firstEventError) {
      const setupRequired = isSupabaseTableMissingError(firstEventError);
      const payload: AdminStatsResponse = {
        configured: false,
        setupRequired,
        days,
        message: setupRequired
          ? "Supabase에 kr_download_events 테이블이 아직 생성되지 않았습니다. supabase/kr_analytics_setup.sql을 실행해 주세요."
          : `다운로드 로그 조회에 실패했습니다: ${firstEventError.message}`,
      };
      return NextResponse.json(payload, {
        status: 200,
        headers: ANALYTICS_NO_STORE_HEADERS,
      });
    }

    const stockCountMap = new Map<string, TopDownloadedStock>();
    for (const ev of (topEventsRaw ?? []) as Array<{
      ticker: string;
      company_name: string;
    }>) {
      const ticker = (ev.ticker || "").trim();
      if (!ticker) continue;
      const existing = stockCountMap.get(ticker);
      if (existing) {
        existing.count += 1;
        if (!existing.companyName && ev.company_name) {
          existing.companyName = ev.company_name;
        }
      } else {
        stockCountMap.set(ticker, {
          ticker,
          companyName: ev.company_name || ticker,
          count: 1,
        });
      }
    }

    const topStocks = Array.from(stockCountMap.values())
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return a.ticker.localeCompare(b.ticker);
      })
      .slice(0, 20);

    const recentDownloads: RecentDownloadEvent[] = (
      (recentRaw ?? []) as DownloadEventRow[]
    ).map((ev) => ({
      id: ev.id,
      createdAt: ev.created_at,
      statDate: ev.stat_date,
      ticker: ev.ticker,
      companyName: ev.company_name,
      deviceType: normalizeDeviceType(ev.device_type),
    }));

    const payload: AdminStatsResponse = {
      configured: true,
      setupRequired: false,
      days,
      today: todayPoint,
      totals: {
        uniqueVisitors: totalUv,
        pageViews: totalPv,
        downloads: totalDl,
        trackingSince,
      },
      daily,
      topStocks,
      recentDownloads,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    const payload: AdminStatsResponse = {
      configured: false,
      setupRequired: isSupabaseTableMissingError(error),
      days,
      message:
        error instanceof Error
          ? error.message
          : "통계 조회 중 알 수 없는 오류가 발생했습니다.",
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }
}
