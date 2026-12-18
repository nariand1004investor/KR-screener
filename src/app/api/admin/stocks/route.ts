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
  normalizeDeviceType,
  parseStatsRangeKey,
} from "@/lib/analytics";
import {
  getSupabaseAdmin,
  isSupabaseRpcMissingError,
  isSupabaseTableMissingError,
} from "@/lib/supabase-admin";
import type {
  AdminStockStatsItem,
  AdminStocksResponse,
  AdminStocksSummary,
  SortDir,
  StockSortKey,
  TrendStatus,
} from "@/types/analytics";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const PAGE_CHUNK_SIZE = 1000;
const MAX_SCAN_ROWS = 100_000;

interface RpcStockRow {
  ticker: string;
  company_name: string | null;
  corp_code: string | null;
  downloads: number | string | null;
  daily_unique_downloaders: number | string | null;
  active_days: number | string | null;
  desktop_count: number | string | null;
  mobile_count: number | string | null;
  inapp_count: number | string | null;
  first_downloaded_at: string;
  last_downloaded_at: string;
  prev_downloads: number | string | null;
}

interface RawDownloadEventRow {
  id: number;
  stat_date: string;
  ticker: string;
  corp_code: string | null;
  company_name: string;
  visitor_hash: string | null;
  device_type: string | null;
  created_at: string;
}

interface RawStockAgg {
  ticker: string;
  companyName: string;
  corpCode: string | null;
  downloads: number;
  dailyUniqueDownloaders: number;
  activeDays: number;
  desktopCount: number;
  mobileCount: number;
  inappCount: number;
  firstDownloadedAt: string;
  lastDownloadedAt: string;
  prevDownloads: number;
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

function parseSortKey(raw: string | null): StockSortKey {
  if (
    raw === "downloads" ||
    raw === "unique" ||
    raw === "activeDays" ||
    raw === "delta" ||
    raw === "recent" ||
    raw === "name"
  ) {
    return raw;
  }
  return "downloads";
}

function parseSortDir(raw: string | null): SortDir {
  return raw === "asc" ? "asc" : "desc";
}

function emptySummary(): AdminStocksSummary {
  return {
    totalDownloads: 0,
    uniqueTickers: 0,
    totalDailyUniqueDownloaders: 0,
    deviceTotals: { desktop: 0, mobile: 0, inapp: 0 },
    prevTotalDownloads: null,
    topStock: null,
  };
}

async function fetchEventsRange(
  supabase: SupabaseClient,
  startDate: string | null,
  endDate: string | null
): Promise<RawDownloadEventRow[]> {
  const rows: RawDownloadEventRow[] = [];
  for (let offset = 0; offset < MAX_SCAN_ROWS; offset += PAGE_CHUNK_SIZE) {
    let query = supabase
      .from("kr_download_events")
      .select(
        "id, stat_date, ticker, corp_code, company_name, visitor_hash, device_type, created_at"
      )
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_CHUNK_SIZE - 1);

    if (startDate) query = query.gte("stat_date", startDate);
    if (endDate) query = query.lte("stat_date", endDate);

    const { data, error } = await query;
    if (error) {
      throw error;
    }

    const batch = (data ?? []) as RawDownloadEventRow[];
    rows.push(...batch);
    if (batch.length < PAGE_CHUNK_SIZE) {
      break;
    }
  }
  return rows;
}

function aggregateFallbackRows(
  curRows: RawDownloadEventRow[],
  prevRows: RawDownloadEventRow[]
): { aggs: RawStockAgg[]; prevTotalDownloads: number | null } {
  const prevCounts = new Map<string, number>();
  for (const row of prevRows) {
    const ticker = (row.ticker || "").trim();
    if (!ticker) continue;
    prevCounts.set(ticker, (prevCounts.get(ticker) ?? 0) + 1);
  }

  interface MutableBucket {
    ticker: string;
    companyName: string;
    companyNameAt: string;
    companyNameId: number;
    corpCode: string | null;
    corpCodeAt: string;
    corpCodeId: number;
    downloads: number;
    uniqueKeys: Set<string>;
    activeDays: Set<string>;
    desktopCount: number;
    mobileCount: number;
    inappCount: number;
    firstDownloadedAt: string;
    lastDownloadedAt: string;
  }

  const buckets = new Map<string, MutableBucket>();

  for (const row of curRows) {
    const ticker = (row.ticker || "").trim();
    if (!ticker) continue;

    const device = normalizeDeviceType(row.device_type);
    const uniqueKey = `${row.stat_date}:${row.visitor_hash ?? `anon-${row.id}`}`;
    const existing = buckets.get(ticker);

    if (!existing) {
      buckets.set(ticker, {
        ticker,
        companyName: row.company_name || ticker,
        companyNameAt: row.created_at,
        companyNameId: row.id,
        corpCode: row.corp_code ?? null,
        corpCodeAt: row.corp_code ? row.created_at : "",
        corpCodeId: row.corp_code ? row.id : -1,
        downloads: 1,
        uniqueKeys: new Set([uniqueKey]),
        activeDays: new Set([row.stat_date]),
        desktopCount: device === "desktop" ? 1 : 0,
        mobileCount: device === "mobile" ? 1 : 0,
        inappCount: device === "inapp" ? 1 : 0,
        firstDownloadedAt: row.created_at,
        lastDownloadedAt: row.created_at,
      });
      continue;
    }

    existing.downloads += 1;
    existing.uniqueKeys.add(uniqueKey);
    existing.activeDays.add(row.stat_date);
    if (device === "desktop") existing.desktopCount += 1;
    else if (device === "mobile") existing.mobileCount += 1;
    else existing.inappCount += 1;

    if (row.created_at < existing.firstDownloadedAt) {
      existing.firstDownloadedAt = row.created_at;
    }
    if (row.created_at > existing.lastDownloadedAt) {
      existing.lastDownloadedAt = row.created_at;
    }

    if (
      row.created_at > existing.companyNameAt ||
      (row.created_at === existing.companyNameAt &&
        row.id > existing.companyNameId)
    ) {
      existing.companyName = row.company_name || existing.companyName;
      existing.companyNameAt = row.created_at;
      existing.companyNameId = row.id;
    }

    if (
      row.corp_code &&
      (row.created_at > existing.corpCodeAt ||
        (row.created_at === existing.corpCodeAt && row.id > existing.corpCodeId))
    ) {
      existing.corpCode = row.corp_code;
      existing.corpCodeAt = row.created_at;
      existing.corpCodeId = row.id;
    }
  }

  const aggs: RawStockAgg[] = Array.from(buckets.values()).map((b) => ({
    ticker: b.ticker,
    companyName: b.companyName,
    corpCode: b.corpCode,
    downloads: b.downloads,
    dailyUniqueDownloaders: b.uniqueKeys.size,
    activeDays: b.activeDays.size,
    desktopCount: b.desktopCount,
    mobileCount: b.mobileCount,
    inappCount: b.inappCount,
    firstDownloadedAt: b.firstDownloadedAt,
    lastDownloadedAt: b.lastDownloadedAt,
    prevDownloads: prevCounts.get(b.ticker) ?? 0,
  }));

  return {
    aggs,
    prevTotalDownloads: prevRows.length,
  };
}

async function fetchStatsWithRpc(
  supabase: SupabaseClient,
  startDate: string | null,
  endDate: string | null,
  prevStartDate: string | null,
  prevEndDate: string | null
): Promise<{
  rpcMode: boolean;
  aggs: RawStockAgg[];
  prevTotalDownloads: number | null;
}> {
  const rpcRows: RpcStockRow[] = [];
  let rpcMissing = false;

  for (let offset = 0; offset < MAX_SCAN_ROWS; offset += PAGE_CHUNK_SIZE) {
    const { data, error } = await supabase
      .rpc("kr_get_stock_download_stats", {
        p_start_date: startDate,
        p_end_date: endDate,
        p_prev_start_date: prevStartDate,
        p_prev_end_date: prevEndDate,
      })
      .range(offset, offset + PAGE_CHUNK_SIZE - 1);

    if (error) {
      if (isSupabaseRpcMissingError(error)) {
        rpcMissing = true;
        break;
      }
      throw error;
    }

    const batch = (data ?? []) as RpcStockRow[];
    rpcRows.push(...batch);
    if (batch.length < PAGE_CHUNK_SIZE) {
      break;
    }
  }

  if (!rpcMissing) {
    let prevTotalDownloads: number | null = null;
    if (prevStartDate && prevEndDate) {
      const { count, error: prevCountError } = await supabase
        .from("kr_download_events")
        .select("id", { count: "exact", head: true })
        .gte("stat_date", prevStartDate)
        .lte("stat_date", prevEndDate);

      if (prevCountError) {
        throw prevCountError;
      }
      prevTotalDownloads = count ?? 0;
    }

    const aggs: RawStockAgg[] = rpcRows.map((row) => ({
      ticker: row.ticker,
      companyName: row.company_name || row.ticker,
      corpCode: row.corp_code ?? null,
      downloads: Number(row.downloads ?? 0) || 0,
      dailyUniqueDownloaders: Number(row.daily_unique_downloaders ?? 0) || 0,
      activeDays: Number(row.active_days ?? 0) || 0,
      desktopCount: Number(row.desktop_count ?? 0) || 0,
      mobileCount: Number(row.mobile_count ?? 0) || 0,
      inappCount: Number(row.inapp_count ?? 0) || 0,
      firstDownloadedAt: row.first_downloaded_at,
      lastDownloadedAt: row.last_downloaded_at,
      prevDownloads: Number(row.prev_downloads ?? 0) || 0,
    }));

    return { rpcMode: true, aggs, prevTotalDownloads };
  }

  const [curRows, prevRows] = await Promise.all([
    fetchEventsRange(supabase, startDate, endDate),
    prevStartDate && prevEndDate
      ? fetchEventsRange(supabase, prevStartDate, prevEndDate)
      : Promise.resolve([]),
  ]);

  const fallback = aggregateFallbackRows(curRows, prevRows);
  return {
    rpcMode: false,
    aggs: fallback.aggs,
    prevTotalDownloads:
      prevStartDate && prevEndDate ? fallback.prevTotalDownloads : null,
  };
}

function compareItems(
  a: AdminStockStatsItem,
  b: AdminStockStatsItem,
  sort: StockSortKey,
  dir: SortDir
): number {
  const mult = dir === "asc" ? 1 : -1;
  let diff = 0;
  switch (sort) {
    case "downloads":
      diff = a.downloads - b.downloads;
      break;
    case "unique":
      diff = a.dailyUniqueDownloaders - b.dailyUniqueDownloaders;
      break;
    case "activeDays":
      diff = a.activeDays - b.activeDays;
      break;
    case "delta":
      diff = (a.deltaDownloads ?? 0) - (b.deltaDownloads ?? 0);
      break;
    case "recent":
      diff = a.lastDownloadedAt.localeCompare(b.lastDownloadedAt);
      break;
    case "name":
      diff = a.companyName.localeCompare(b.companyName, "ko");
      break;
  }
  if (diff !== 0) {
    return diff * mult;
  }
  return a.rank - b.rank;
}

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) {
    return NextResponse.json(
      { error: "관리자 인증이 필요합니다." },
      { status: 401, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const searchParams = request.nextUrl.searchParams;
  const days = parseStatsRangeKey(searchParams.get("days"));
  const q = (searchParams.get("q") ?? "").trim().toLowerCase();
  const minDownloads = parsePositiveInt(
    searchParams.get("minDownloads"),
    1,
    1,
    10_000
  );
  const sort = parseSortKey(searchParams.get("sort"));
  const dir = parseSortDir(searchParams.get("dir"));
  const page = parsePositiveInt(searchParams.get("page"), 1, 1, 100_000);
  const pageSize = parsePositiveInt(searchParams.get("pageSize"), 50, 1, 200);
  const exportMode = searchParams.get("export");

  const range = computeStatsDateRange(days);
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    if (exportMode === "csv") {
      return NextResponse.json(
        { error: "Supabase 환경 변수가 설정되지 않았습니다." },
        { status: 503, headers: ANALYTICS_NO_STORE_HEADERS }
      );
    }
    const payload: AdminStocksResponse = {
      configured: false,
      setupRequired: true,
      rpcMode: false,
      days,
      range,
      message:
        "SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY 환경 변수가 설정되지 않았습니다.",
      summary: emptySummary(),
      topChart: [],
      totalFiltered: 0,
      page,
      pageSize,
      items: [],
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }

  try {
    const { rpcMode, aggs, prevTotalDownloads } = await fetchStatsWithRpc(
      supabase,
      range.startDate,
      range.endDate,
      range.prevStartDate,
      range.prevEndDate
    );

    const sortedByDefault = [...aggs].sort((a, b) => {
      if (b.downloads !== a.downloads) return b.downloads - a.downloads;
      if (b.lastDownloadedAt !== a.lastDownloadedAt) {
        return b.lastDownloadedAt.localeCompare(a.lastDownloadedAt);
      }
      return a.ticker.localeCompare(b.ticker);
    });

    let totalDownloads = 0;
    let totalDailyUniqueDownloaders = 0;
    const deviceTotals = { desktop: 0, mobile: 0, inapp: 0 };

    for (const row of sortedByDefault) {
      totalDownloads += row.downloads;
      totalDailyUniqueDownloaders += row.dailyUniqueDownloaders;
      deviceTotals.desktop += row.desktopCount;
      deviceTotals.mobile += row.mobileCount;
      deviceTotals.inapp += row.inappCount;
    }

    const enriched: AdminStockStatsItem[] = sortedByDefault.map((row, idx) => {
      const sharePct =
        totalDownloads > 0
          ? Number(((row.downloads / totalDownloads) * 100).toFixed(1))
          : 0;
      const avgPerDailyUnique =
        row.dailyUniqueDownloaders > 0
          ? Number((row.downloads / row.dailyUniqueDownloaders).toFixed(2))
          : 0;

      let deltaDownloads: number | null = null;
      let trendStatus: TrendStatus = "na";
      if (days !== "all") {
        deltaDownloads = row.downloads - row.prevDownloads;
        if (row.prevDownloads === 0) {
          trendStatus = "new";
        } else if (deltaDownloads > 0) {
          trendStatus = "up";
        } else if (deltaDownloads < 0) {
          trendStatus = "down";
        } else {
          trendStatus = "flat";
        }
      }

      return {
        rank: idx + 1,
        ticker: row.ticker,
        companyName: row.companyName,
        corpCode: row.corpCode,
        downloads: row.downloads,
        dailyUniqueDownloaders: row.dailyUniqueDownloaders,
        activeDays: row.activeDays,
        desktopCount: row.desktopCount,
        mobileCount: row.mobileCount,
        inappCount: row.inappCount,
        firstDownloadedAt: row.firstDownloadedAt,
        lastDownloadedAt: row.lastDownloadedAt,
        prevDownloads: row.prevDownloads,
        sharePct,
        avgPerDailyUnique,
        deltaDownloads,
        trendStatus,
      };
    });

    const topItem = enriched[0] ?? null;
    const summary: AdminStocksSummary = {
      totalDownloads,
      uniqueTickers: enriched.length,
      totalDailyUniqueDownloaders,
      deviceTotals,
      prevTotalDownloads,
      topStock: topItem
        ? {
            ticker: topItem.ticker,
            companyName: topItem.companyName,
            downloads: topItem.downloads,
            sharePct: topItem.sharePct,
          }
        : null,
    };

    const filtered = enriched.filter((item) => {
      if (item.downloads < minDownloads) return false;
      if (!q) return true;
      return (
        item.companyName.toLowerCase().includes(q) ||
        item.ticker.toLowerCase().includes(q)
      );
    });

    const sorted = [...filtered].sort((a, b) => compareItems(a, b, sort, dir));

    if (exportMode === "csv") {
      const todayKst = getKstDateString();
      const filename = `kr-screener-stocks-${getDaysExportLabel(days)}-${todayKst}.csv`;
      const csv = buildCsvContent(
        [
          "순위",
          "종목코드",
          "기업명",
          "법인코드",
          "다운로드",
          "점유율(%)",
          "순다운로드(일별)",
          "발생일수",
          "일별순이용자당평균",
          "직전기간다운로드",
          "직전대비증감",
          "PC",
          "모바일",
          "인앱",
          "최초다운로드(KST)",
          "최근다운로드(KST)",
        ],
        sorted.map((item) => [
          item.rank,
          item.ticker,
          item.companyName,
          item.corpCode ?? "",
          item.downloads,
          item.sharePct.toFixed(1),
          item.dailyUniqueDownloaders,
          item.activeDays,
          item.avgPerDailyUnique.toFixed(2),
          days === "all" ? "" : item.prevDownloads,
          item.deltaDownloads ?? "",
          item.desktopCount,
          item.mobileCount,
          item.inappCount,
          formatKstIsoForCsv(item.firstDownloadedAt),
          formatKstIsoForCsv(item.lastDownloadedAt),
        ])
      );
      return createCsvResponse(csv, filename);
    }

    const totalFiltered = sorted.length;
    const offset = (page - 1) * pageSize;
    const items = sorted.slice(offset, offset + pageSize);

    const payload: AdminStocksResponse = {
      configured: true,
      setupRequired: false,
      rpcMode,
      days,
      range,
      summary,
      topChart: enriched.slice(0, 10),
      totalFiltered,
      page,
      pageSize,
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
            : "종목별 통계 CSV 생성에 실패했습니다.",
        },
        { status: 500, headers: ANALYTICS_NO_STORE_HEADERS }
      );
    }
    const payload: AdminStocksResponse = {
      configured: false,
      setupRequired,
      rpcMode: false,
      days,
      range,
      message: setupRequired
        ? "Supabase에 kr_download_events 테이블이 아직 생성되지 않았습니다. supabase/kr_analytics_setup.sql을 실행해 주세요."
        : error instanceof Error
        ? error.message
        : "종목별 통계 조회에 실패했습니다.",
      summary: emptySummary(),
      topChart: [],
      totalFiltered: 0,
      page,
      pageSize,
      items: [],
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }
}
