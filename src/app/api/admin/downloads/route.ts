import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdminRequest } from "@/lib/admin-auth";
import {
  ANALYTICS_NO_STORE_HEADERS,
  buildCsvContent,
  computeStatsDateRange,
  createCsvResponse,
  formatKstIsoForCsv,
  getDaysExportLabel,
  getKstDateString,
  isValidAdminTicker,
  normalizeDeviceType,
  parseStatsRangeKey,
  sanitizePostgrestSearchTerm,
} from "@/lib/analytics";
import {
  getSupabaseAdmin,
  isSupabaseTableMissingError,
} from "@/lib/supabase-admin";
import type {
  AdminDateRangeInfo,
  AdminDownloadLogItem,
  AdminDownloadsResponse,
  DeviceType,
} from "@/types/analytics";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const CSV_MAX_ROWS = 5000;
const CSV_CHUNK_SIZE = 1000;

type DeviceFilter = "all" | DeviceType;

interface LogRow {
  id: number;
  created_at: string;
  stat_date: string;
  ticker: string;
  corp_code: string | null;
  company_name: string;
  device_type: string | null;
}

function parsePositiveInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseDeviceFilter(raw: string | null): DeviceFilter {
  if (raw === "desktop" || raw === "mobile" || raw === "inapp") {
    return raw;
  }
  return "all";
}

function formatDeviceLabelForCsv(device: DeviceType): string {
  if (device === "mobile") return "모바일";
  if (device === "inapp") return "인앱";
  return "PC";
}

function buildFilteredLogQuery(
  supabase: SupabaseClient,
  options: {
    select: string;
    head?: boolean;
    count?: "exact";
    range: AdminDateRangeInfo;
    ticker: string | null;
    q: string;
    device?: DeviceFilter;
  }
) {
  let query = supabase.from("kr_download_events").select(options.select, {
    head: options.head,
    count: options.count,
  });

  if (options.range.startDate) {
    query = query.gte("stat_date", options.range.startDate);
  }
  if (options.range.endDate) {
    query = query.lte("stat_date", options.range.endDate);
  }
  if (options.ticker) {
    query = query.eq("ticker", options.ticker);
  }
  if (options.q) {
    query = query.or(
      `company_name.ilike.%${options.q}%,ticker.ilike.%${options.q}%`
    );
  }
  if (options.device && options.device !== "all") {
    query = query.eq("device_type", options.device);
  }

  return query;
}

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) {
    return NextResponse.json(
      { error: "관리자 인증이 필요합니다." },
      { status: 401, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const sp = request.nextUrl.searchParams;
  const days = parseStatsRangeKey(sp.get("days"));
  const rawTicker = (sp.get("ticker") ?? "").trim();

  if (rawTicker && !isValidAdminTicker(rawTicker)) {
    return NextResponse.json(
      { error: "유효한 6자리 종목코드가 아닙니다." },
      { status: 400, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const ticker = rawTicker ? rawTicker.toUpperCase() : null;
  const q = sanitizePostgrestSearchTerm(sp.get("q") ?? "");
  const device = parseDeviceFilter(sp.get("device"));
  const page = parsePositiveInt(sp.get("page"), 1, 1, 100_000);
  const pageSize = parsePositiveInt(sp.get("pageSize"), 50, 1, 200);
  const exportMode = sp.get("export");

  const range = computeStatsDateRange(days);
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    if (exportMode === "csv") {
      return NextResponse.json(
        { error: "Supabase 환경 변수가 설정되지 않았습니다." },
        { status: 503, headers: ANALYTICS_NO_STORE_HEADERS }
      );
    }
    const payload: AdminDownloadsResponse = {
      configured: false,
      setupRequired: true,
      days,
      message:
        "SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY 환경 변수가 설정되지 않았습니다.",
      totalCount: 0,
      page,
      pageSize,
      deviceCounts: { desktop: 0, mobile: 0, inapp: 0 },
      items: [],
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }

  try {
    if (exportMode === "csv") {
      const exportRows: LogRow[] = [];
      for (let offset = 0; offset < CSV_MAX_ROWS; offset += CSV_CHUNK_SIZE) {
        const end = Math.min(offset + CSV_CHUNK_SIZE - 1, CSV_MAX_ROWS - 1);
        const { data, error } = await buildFilteredLogQuery(supabase, {
          select:
            "id, created_at, stat_date, ticker, corp_code, company_name, device_type",
          range,
          ticker,
          q,
          device,
        })
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(offset, end);

        if (error) {
          throw error;
        }

        const batch = (data ?? []) as unknown as LogRow[];
        exportRows.push(...batch);
        if (batch.length < CSV_CHUNK_SIZE) {
          break;
        }
      }

      const todayKst = getKstDateString();
      const filename = `kr-screener-downloads-${getDaysExportLabel(days)}-${todayKst}.csv`;
      const csv = buildCsvContent(
        ["시각(KST)", "기준일", "종목코드", "기업명", "법인코드", "기기"],
        exportRows.map((row) => [
          formatKstIsoForCsv(row.created_at),
          row.stat_date,
          row.ticker,
          row.company_name,
          row.corp_code ?? "",
          formatDeviceLabelForCsv(normalizeDeviceType(row.device_type)),
        ])
      );
      return createCsvResponse(csv, filename);
    }

    const offset = (page - 1) * pageSize;

    const [
      { data: rowsRaw, count: filteredCount, error: listError },
      { count: desktopCount, error: desktopError },
      { count: mobileCount, error: mobileError },
      { count: inappCount, error: inappError },
    ] = await Promise.all([
      buildFilteredLogQuery(supabase, {
        select:
          "id, created_at, stat_date, ticker, corp_code, company_name, device_type",
        count: "exact",
        range,
        ticker,
        q,
        device,
      })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + pageSize - 1),
      buildFilteredLogQuery(supabase, {
        select: "id",
        head: true,
        count: "exact",
        range,
        ticker,
        q,
        device: "desktop",
      }),
      buildFilteredLogQuery(supabase, {
        select: "id",
        head: true,
        count: "exact",
        range,
        ticker,
        q,
        device: "mobile",
      }),
      buildFilteredLogQuery(supabase, {
        select: "id",
        head: true,
        count: "exact",
        range,
        ticker,
        q,
        device: "inapp",
      }),
    ]);

    const firstError = listError || desktopError || mobileError || inappError;
    if (firstError) {
      throw firstError;
    }

    const items: AdminDownloadLogItem[] = (
      (rowsRaw ?? []) as unknown as LogRow[]
    ).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      statDate: row.stat_date,
      ticker: row.ticker,
      companyName: row.company_name,
      corpCode: row.corp_code ?? null,
      deviceType: normalizeDeviceType(row.device_type),
    }));

    const payload: AdminDownloadsResponse = {
      configured: true,
      setupRequired: false,
      days,
      totalCount: filteredCount ?? 0,
      page,
      pageSize,
      deviceCounts: {
        desktop: desktopCount ?? 0,
        mobile: mobileCount ?? 0,
        inapp: inappCount ?? 0,
      },
      items,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    const setupRequired = isSupabaseTableMissingError(error);
    if (exportMode === "csv") {
      return NextResponse.json(
        {
          error: setupRequired
            ? "통계 테이블이 아직 생성되지 않았습니다."
            : "다운로드 로그 CSV 생성에 실패했습니다.",
        },
        { status: 500, headers: ANALYTICS_NO_STORE_HEADERS }
      );
    }
    const payload: AdminDownloadsResponse = {
      configured: false,
      setupRequired,
      days,
      message: setupRequired
        ? "Supabase에 kr_download_events 테이블이 아직 생성되지 않았습니다. supabase/kr_analytics_setup.sql을 실행해 주세요."
        : error instanceof Error
        ? error.message
        : "다운로드 로그 조회에 실패했습니다.",
      totalCount: 0,
      page,
      pageSize,
      deviceCounts: { desktop: 0, mobile: 0, inapp: 0 },
      items: [],
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }
}
