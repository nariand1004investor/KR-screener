"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Award,
  Building2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Info,
  Loader2,
  Search,
  Users,
} from "lucide-react";
import {
  formatCount,
  formatKstDateTime,
  formatPercent,
} from "@/lib/admin-format";
import type {
  AdminStockStatsItem,
  AdminStocksResponse,
  SortDir,
  StatsRangeKey,
  StockSortKey,
} from "@/types/analytics";

interface AdminStocksTabProps {
  days: StatsRangeKey;
  refreshNonce: number;
  onSelectTicker: (ticker: string) => void;
  onUnauthorized: () => void;
}

const MIN_DOWNLOAD_OPTIONS = [
  { value: 1, label: "전체 (1건+)" },
  { value: 2, label: "2건+" },
  { value: 5, label: "5건+" },
  { value: 10, label: "10건+" },
];

const SORT_OPTIONS: { value: StockSortKey; label: string }[] = [
  { value: "downloads", label: "다운로드순" },
  { value: "unique", label: "순다운로드(일별)순" },
  { value: "activeDays", label: "발생 일수순" },
  { value: "delta", label: "직전 대비 증감순" },
  { value: "recent", label: "최근 다운로드순" },
  { value: "name", label: "기업명순" },
];

function renderTrendBadge(item: AdminStockStatsItem) {
  if (item.trendStatus === "na" || item.deltaDownloads === null) {
    return <span className="text-slate-400">-</span>;
  }
  if (item.trendStatus === "new") {
    return (
      <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
        NEW
      </span>
    );
  }
  if (item.trendStatus === "up") {
    return (
      <span className="font-semibold text-emerald-600">
        +{formatCount(item.deltaDownloads)}
      </span>
    );
  }
  if (item.trendStatus === "down") {
    return (
      <span className="font-semibold text-rose-600">
        -{formatCount(Math.abs(item.deltaDownloads))}
      </span>
    );
  }
  return <span className="text-slate-400">-</span>;
}

export default function AdminStocksTab({
  days,
  refreshNonce,
  onSelectTicker,
  onUnauthorized,
}: AdminStocksTabProps) {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [minDownloads, setMinDownloads] = useState<number>(1);
  const [sort, setSort] = useState<StockSortKey>("downloads");
  const [dir, setDir] = useState<SortDir>("desc");
  const [page, setPage] = useState<number>(1);
  const pageSize = 50;

  const [data, setData] = useState<AdminStocksResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [days]);

  const fetchStocks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        days,
        minDownloads: String(minDownloads),
        sort,
        dir,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (debouncedQuery) {
        params.set("q", debouncedQuery);
      }

      const res = await fetch(`/api/admin/stocks?${params.toString()}`, {
        cache: "no-store",
        credentials: "same-origin",
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const payload = (await res.json()) as AdminStocksResponse;
      setData(payload);
    } catch {
      setError("종목별 통계를 불러오는 중 오류가 발생했습니다.");
    } finally {
      setLoading(false);
    }
  }, [
    days,
    debouncedQuery,
    minDownloads,
    sort,
    dir,
    page,
    pageSize,
    onUnauthorized,
  ]);

  useEffect(() => {
    void fetchStocks();
  }, [fetchStocks, refreshNonce]);

  const handleSortColumn = (col: StockSortKey) => {
    if (sort === col) {
      setDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSort(col);
      setDir(col === "name" ? "asc" : "desc");
    }
    setPage(1);
  };

  const handleExportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        days,
        minDownloads: String(minDownloads),
        sort,
        dir,
        export: "csv",
      });
      if (debouncedQuery) {
        params.set("q", debouncedQuery);
      }

      const res = await fetch(`/api/admin/stocks?${params.toString()}`, {
        cache: "no-store",
        credentials: "same-origin",
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] || `kr-screener-stocks-${days}.csv`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError("CSV 내보내기 중 오류가 발생했습니다.");
    } finally {
      setExporting(false);
    }
  };

  const summary = data?.summary;
  const topChart = data?.topChart ?? [];
  const items = data?.items ?? [];
  const totalFiltered = data?.totalFiltered ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

  const deviceTotalCount =
    (summary?.deviceTotals.desktop ?? 0) +
    (summary?.deviceTotals.mobile ?? 0) +
    (summary?.deviceTotals.inapp ?? 0);

  const devicePct = (count: number) =>
    deviceTotalCount > 0
      ? ((count / deviceTotalCount) * 100).toFixed(1)
      : "0.0";

  const periodDelta =
    days !== "all" &&
    summary &&
    summary.prevTotalDownloads !== null &&
    summary.prevTotalDownloads !== undefined
      ? summary.totalDownloads - summary.prevTotalDownloads
      : null;

  const topChartMax = topChart[0]?.downloads ?? 1;

  const SortIndicator = ({ col }: { col: StockSortKey }) => {
    if (sort !== col) return null;
    return dir === "asc" ? (
      <ArrowUp className="ml-0.5 inline h-3 w-3 text-[#1d68b8]" />
    ) : (
      <ArrowDown className="ml-0.5 inline h-3 w-3 text-[#1d68b8]" />
    );
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      {data && data.configured && !data.rpcMode && (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-100/80 px-3.5 py-2 text-xs text-slate-600">
          <Info className="h-3.5 w-3.5 shrink-0 text-[#1d68b8]" />
          <span>
            현재 폴백 집계로 동작 중입니다. 대량 데이터 성능을 위해{" "}
            <code className="rounded bg-white px-1 py-0.5 text-[11px] font-semibold text-slate-800">
              supabase/kr_analytics_stock_detail.sql
            </code>
            을 실행해 주세요.
          </span>
        </div>
      )}

      <section
        aria-label="종목별 다운로드 요약 지표"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>기간 총 다운로드</span>
            <Download className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatCount(summary?.totalDownloads ?? 0)}
            <span className="ml-1 text-sm font-medium text-slate-500">건</span>
          </div>
          <div className="mt-1 text-xs tabular-nums">
            {periodDelta === null ? (
              <span className="text-slate-500">전체 누적 기준</span>
            ) : periodDelta > 0 ? (
              <span className="font-medium text-emerald-600">
                ▲ +{formatCount(periodDelta)} 직전 기간 대비
              </span>
            ) : periodDelta < 0 ? (
              <span className="font-medium text-rose-600">
                ▼ -{formatCount(Math.abs(periodDelta))} 직전 기간 대비
              </span>
            ) : (
              <span className="text-slate-500">직전 기간과 동일</span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>다운로드 발생 종목 수</span>
            <Building2 className="h-4 w-4 text-[#1d68b8]" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatCount(summary?.uniqueTickers ?? 0)}
            <span className="ml-1 text-sm font-medium text-slate-500">
              종목
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            기간 내 1회 이상 다운로드된 고유 기업
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span title="프라이버시 보호를 위해 방문자 해시가 KST 날짜별로 갱신되므로, 하루 내 중복 클릭을 제외한 일별 순이용자 합계입니다.">
              일별 순다운로드 합계
            </span>
            <Users className="h-4 w-4 text-sky-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatCount(summary?.totalDailyUniqueDownloaders ?? 0)}
            <span className="ml-1 text-sm font-medium text-slate-500">명</span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            당일 중복 제외 (종목별 일별 순다운로드 합산)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>최다 다운로드 종목</span>
            <Award className="h-4 w-4 text-amber-500" />
          </div>
          {summary?.topStock ? (
            <>
              <div className="mt-2 truncate text-lg font-bold text-slate-900">
                {summary.topStock.companyName}
              </div>
              <div className="mt-1 text-xs text-slate-600 tabular-nums">
                <span className="font-semibold text-[#1d68b8]">
                  {summary.topStock.ticker}
                </span>{" "}
                · {formatCount(summary.topStock.downloads)}건 (
                {formatPercent(summary.topStock.sharePct)})
              </div>
            </>
          ) : (
            <>
              <div className="mt-2 text-lg font-bold text-slate-400">-</div>
              <div className="mt-1 text-xs text-slate-400">
                집계된 종목 없음
              </div>
            </>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                TOP 10 인기 다운로드 종목
              </h2>
              <p className="text-xs text-slate-500">
                종목을 클릭하면 상세 추이 및 최근 이벤트를 확인할 수 있습니다
              </p>
            </div>
          </div>

          {topChart.length === 0 ? (
            <div className="flex h-48 items-center justify-center text-xs text-slate-400">
              선택한 기간에 다운로드 기록이 없습니다.
            </div>
          ) : (
            <div className="space-y-2">
              {topChart.map((item) => {
                const widthPct = Math.max(
                  4,
                  (item.downloads / Math.max(1, topChartMax)) * 100
                );
                return (
                  <button
                    key={item.ticker}
                    type="button"
                    onClick={() => onSelectTicker(item.ticker)}
                    className="group flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-slate-50"
                  >
                    <span className="w-5 shrink-0 text-right text-xs font-semibold text-slate-400 tabular-nums">
                      {item.rank}
                    </span>
                    <div className="w-32 shrink-0 truncate text-xs sm:w-40">
                      <span className="font-semibold text-slate-800 group-hover:text-[#1d68b8]">
                        {item.companyName}
                      </span>{" "}
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {item.ticker}
                      </span>
                    </div>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-[#1d68b8] transition-all group-hover:bg-[#175496]"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                    <div className="w-24 shrink-0 text-right text-xs tabular-nums">
                      <span className="font-bold text-slate-800">
                        {formatCount(item.downloads)}
                      </span>
                      <span className="ml-1 text-[11px] text-slate-400">
                        ({formatPercent(item.sharePct)})
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              전체 기기별 다운로드 비중
            </h2>
            <p className="text-xs text-slate-500">
              선택한 기간 내 전체 엑셀 다운로드의 접속 환경 분포
            </p>

            <div className="mt-5 flex h-4 w-full overflow-hidden rounded-full bg-slate-100">
              {deviceTotalCount > 0 && (
                <>
                  <div
                    className="bg-slate-600 transition-all"
                    style={{
                      width: `${((summary?.deviceTotals.desktop ?? 0) / deviceTotalCount) * 100}%`,
                    }}
                    title={`PC ${devicePct(summary?.deviceTotals.desktop ?? 0)}%`}
                  />
                  <div
                    className="bg-[#1d68b8] transition-all"
                    style={{
                      width: `${((summary?.deviceTotals.mobile ?? 0) / deviceTotalCount) * 100}%`,
                    }}
                    title={`모바일 ${devicePct(summary?.deviceTotals.mobile ?? 0)}%`}
                  />
                  <div
                    className="bg-amber-500 transition-all"
                    style={{
                      width: `${((summary?.deviceTotals.inapp ?? 0) / deviceTotalCount) * 100}%`,
                    }}
                    title={`인앱 ${devicePct(summary?.deviceTotals.inapp ?? 0)}%`}
                  />
                </>
              )}
            </div>

            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
                  <span>PC (데스크톱)</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                  {formatCount(summary?.deviceTotals.desktop ?? 0)}
                  <span className="ml-1 text-xs font-normal text-slate-500">
                    건
                  </span>
                </div>
                <div className="text-xs text-slate-500 tabular-nums">
                  {devicePct(summary?.deviceTotals.desktop ?? 0)}%
                </div>
              </div>

              <div className="rounded-lg border border-slate-200/80 bg-blue-50/40 p-3">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[#1d68b8]">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#1d68b8]" />
                  <span>모바일 웹</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                  {formatCount(summary?.deviceTotals.mobile ?? 0)}
                  <span className="ml-1 text-xs font-normal text-slate-500">
                    건
                  </span>
                </div>
                <div className="text-xs text-slate-500 tabular-nums">
                  {devicePct(summary?.deviceTotals.mobile ?? 0)}%
                </div>
              </div>

              <div className="rounded-lg border border-slate-200/80 bg-amber-50/40 p-3">
                <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
                  <span>인앱 브라우저</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                  {formatCount(summary?.deviceTotals.inapp ?? 0)}
                  <span className="ml-1 text-xs font-normal text-slate-500">
                    건
                  </span>
                </div>
                <div className="text-xs text-slate-500 tabular-nums">
                  {devicePct(summary?.deviceTotals.inapp ?? 0)}%
                </div>
              </div>
            </div>
          </div>

          <p className="mt-4 text-[11px] text-slate-400">
            인앱 브라우저는 카카오톡·네이버·인스타그램·라인 등에서 열린
            요청을 기준으로 분류됩니다.
          </p>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200/90 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="기업명 또는 종목코드 검색"
                aria-label="종목 검색"
                className="w-52 rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15 sm:w-60"
              />
            </div>

            <select
              value={minDownloads}
              onChange={(e) => {
                setMinDownloads(Number(e.target.value));
                setPage(1);
              }}
              aria-label="최소 다운로드 건수 필터"
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-[#1d68b8] focus:outline-none"
            >
              {MIN_DOWNLOAD_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              value={sort}
              onChange={(e) => {
                const nextSort = e.target.value as StockSortKey;
                setSort(nextSort);
                setDir(nextSort === "name" ? "asc" : "desc");
                setPage(1);
              }}
              aria-label="정렬 기준"
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-[#1d68b8] focus:outline-none"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500 tabular-nums">
              검색 결과{" "}
              <strong className="text-slate-800">
                {formatCount(totalFiltered)}
              </strong>
              개 종목
            </span>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={exporting || totalFiltered === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8] disabled:opacity-50"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5" />
              )}
              <span>CSV 내보내기</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">순위</th>
                <th className="px-3.5 py-2.5 font-semibold">
                  <button
                    type="button"
                    onClick={() => handleSortColumn("name")}
                    className="inline-flex items-center hover:text-slate-900"
                  >
                    기업명 (코드)
                    <SortIndicator col="name" />
                  </button>
                </th>
                <th className="px-3.5 py-2.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={() => handleSortColumn("downloads")}
                    className="inline-flex items-center hover:text-slate-900"
                  >
                    다운로드
                    <SortIndicator col="downloads" />
                  </button>
                </th>
                <th className="px-3.5 py-2.5 text-right font-semibold">
                  점유율
                </th>
                <th
                  className="px-3.5 py-2.5 text-right font-semibold"
                  title="프라이버시 보호를 위해 방문자 해시가 KST 날짜별로 갱신되므로, 하루 내 중복 클릭을 제외한 일별 순이용자 합계입니다."
                >
                  <button
                    type="button"
                    onClick={() => handleSortColumn("unique")}
                    className="inline-flex items-center hover:text-slate-900"
                  >
                    순다운로드(일별)
                    <SortIndicator col="unique" />
                  </button>
                </th>
                <th className="px-3.5 py-2.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={() => handleSortColumn("activeDays")}
                    className="inline-flex items-center hover:text-slate-900"
                  >
                    발생 일수
                    <SortIndicator col="activeDays" />
                  </button>
                </th>
                <th className="px-3.5 py-2.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={() => handleSortColumn("delta")}
                    className="inline-flex items-center hover:text-slate-900"
                  >
                    직전 대비
                    <SortIndicator col="delta" />
                  </button>
                </th>
                <th className="px-3.5 py-2.5 text-center font-semibold">
                  기기 (PC/모바일/인앱)
                </th>
                <th className="px-3.5 py-2.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={() => handleSortColumn("recent")}
                    className="inline-flex items-center hover:text-slate-900"
                  >
                    최근 다운로드(KST)
                    <SortIndicator col="recent" />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {loading && items.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-12 text-center text-slate-400"
                  >
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-[#1d68b8]" />
                    종목별 통계를 불러오는 중...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-12 text-center text-slate-400"
                  >
                    선택한 기간에 다운로드 기록이 없습니다.
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr
                    key={item.ticker}
                    onClick={() => onSelectTicker(item.ticker)}
                    className="cursor-pointer transition-colors hover:bg-[#f5f9fe]"
                  >
                    <td className="px-3.5 py-2.5 font-medium text-slate-400">
                      {item.rank}
                    </td>
                    <td className="px-3.5 py-2.5">
                      <span className="font-semibold text-slate-900">
                        {item.companyName}
                      </span>{" "}
                      <span className="text-[11px] font-bold text-[#1d68b8]">
                        ({item.ticker})
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-bold text-slate-900">
                      {formatCount(item.downloads)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600">
                      {formatPercent(item.sharePct)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-700">
                      {formatCount(item.dailyUniqueDownloaders)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600">
                      {formatCount(item.activeDays)}일
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      {renderTrendBadge(item)}
                    </td>
                    <td className="px-3.5 py-2.5 text-center text-[11px] text-slate-600">
                      {formatCount(item.desktopCount)} /{" "}
                      {formatCount(item.mobileCount)} /{" "}
                      {formatCount(item.inappCount)}
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 text-right text-slate-500">
                      {formatKstDateTime(item.lastDownloadedAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">
          <span className="tabular-nums">
            페이지 {page} / {totalPages}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>이전</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <span>다음</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
