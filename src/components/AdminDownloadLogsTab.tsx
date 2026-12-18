"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Loader2,
  Search,
  X,
} from "lucide-react";
import {
  DEVICE_LABELS,
  formatCount,
  formatKstDateTime,
} from "@/lib/admin-format";
import type {
  AdminDownloadsResponse,
  DeviceType,
  StatsRangeKey,
} from "@/types/analytics";

interface AdminDownloadLogsTabProps {
  days: StatsRangeKey;
  refreshNonce: number;
  tickerFilter: string | null;
  onClearTickerFilter: () => void;
  onSelectTicker: (ticker: string) => void;
  onUnauthorized: () => void;
}

type DeviceFilter = "all" | DeviceType;

export default function AdminDownloadLogsTab({
  days,
  refreshNonce,
  tickerFilter,
  onClearTickerFilter,
  onSelectTicker,
  onUnauthorized,
}: AdminDownloadLogsTabProps) {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [device, setDevice] = useState<DeviceFilter>("all");
  const [page, setPage] = useState<number>(1);
  const pageSize = 50;

  const [data, setData] = useState<AdminDownloadsResponse | null>(null);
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
  }, [days, tickerFilter, device]);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        days,
        device,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (tickerFilter) {
        params.set("ticker", tickerFilter);
      }
      if (debouncedQuery) {
        params.set("q", debouncedQuery);
      }

      const res = await fetch(`/api/admin/downloads?${params.toString()}`, {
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

      const payload = (await res.json()) as AdminDownloadsResponse;
      setData(payload);
    } catch {
      setError("다운로드 로그를 불러오는 중 오류가 발생했습니다.");
    } finally {
      setLoading(false);
    }
  }, [
    days,
    tickerFilter,
    debouncedQuery,
    device,
    page,
    pageSize,
    onUnauthorized,
  ]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs, refreshNonce]);

  const handleExportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        days,
        device,
        export: "csv",
      });
      if (tickerFilter) {
        params.set("ticker", tickerFilter);
      }
      if (debouncedQuery) {
        params.set("q", debouncedQuery);
      }

      const res = await fetch(`/api/admin/downloads?${params.toString()}`, {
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
      const filename = match?.[1] || `kr-screener-downloads-${days}.csv`;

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

  const deviceCounts = data?.deviceCounts ?? {
    desktop: 0,
    mobile: 0,
    inapp: 0,
  };
  const allDeviceTotal =
    deviceCounts.desktop + deviceCounts.mobile + deviceCounts.inapp;
  const totalCount = data?.totalCount ?? 0;
  const items = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const deviceOptions: {
    key: DeviceFilter;
    label: string;
    count: number;
  }[] = [
    { key: "all", label: "전체", count: allDeviceTotal },
    { key: "desktop", label: "PC", count: deviceCounts.desktop },
    { key: "mobile", label: "모바일", count: deviceCounts.mobile },
    { key: "inapp", label: "인앱", count: deviceCounts.inapp },
  ];

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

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
                aria-label="다운로드 로그 검색"
                className="w-52 rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15 sm:w-60"
              />
            </div>

            {tickerFilter && (
              <span className="inline-flex items-center gap-1 rounded-md border border-[#1d68b8]/30 bg-[#e8f1fb] px-2.5 py-1 text-xs font-semibold text-[#1d68b8]">
                <span>종목 필터: {tickerFilter}</span>
                <button
                  type="button"
                  onClick={onClearTickerFilter}
                  aria-label="종목 필터 해제"
                  className="rounded p-0.5 hover:bg-[#1d68b8]/15"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            <div
              role="group"
              aria-label="기기 필터"
              className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-50 p-0.5"
            >
              {deviceOptions.map((opt) => {
                const active = device === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDevice(opt.key)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors tabular-nums ${
                      active
                        ? "bg-white font-semibold text-[#1d68b8] shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {opt.label}{" "}
                    <span className="text-[11px] text-slate-400">
                      {formatCount(opt.count)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500 tabular-nums">
              총{" "}
              <strong className="text-slate-800">
                {formatCount(totalCount)}
              </strong>
              건
            </span>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={exporting || totalCount === 0}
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
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-semibold">시각 (KST)</th>
                <th className="px-4 py-2.5 font-semibold">기준일</th>
                <th className="px-4 py-2.5 font-semibold">기업명</th>
                <th className="px-4 py-2.5 font-semibold">종목코드</th>
                <th className="px-4 py-2.5 text-right font-semibold">기기</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {loading && items.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-12 text-center text-slate-400"
                  >
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-[#1d68b8]" />
                    다운로드 로그를 불러오는 중...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-12 text-center text-slate-400"
                  >
                    조건에 해당하는 다운로드 로그가 없습니다.
                  </td>
                </tr>
              ) : (
                items.map((ev) => {
                  const badge =
                    DEVICE_LABELS[ev.deviceType] ?? DEVICE_LABELS.desktop;
                  return (
                    <tr
                      key={ev.id}
                      onClick={() => onSelectTicker(ev.ticker)}
                      className="cursor-pointer transition-colors hover:bg-[#f5f9fe]"
                    >
                      <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">
                        {formatKstDateTime(ev.createdAt, true)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-slate-500">
                        {ev.statDate}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">
                        {ev.companyName}
                      </td>
                      <td className="px-4 py-2.5 font-bold text-[#1d68b8]">
                        {ev.ticker}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <span
                          className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">
          <span className="tabular-nums">
            페이지 {page} / {totalPages} (최대 5,000건 CSV 내보내기 지원)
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
