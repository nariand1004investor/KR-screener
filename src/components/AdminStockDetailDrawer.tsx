"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  ExternalLink,
  Loader2,
  X,
} from "lucide-react";
import {
  DEVICE_LABELS,
  formatCount,
  formatKstDateTime,
  formatPercent,
} from "@/lib/admin-format";
import type {
  AdminStockDetailResponse,
  StatsRangeKey,
  StockDailyDownloadPoint,
} from "@/types/analytics";

interface AdminStockDetailDrawerProps {
  ticker: string | null;
  days: StatsRangeKey;
  refreshNonce: number;
  onClose: () => void;
  onViewLogs: (ticker: string) => void;
  onUnauthorized: () => void;
}

function StockDailyBarChart({ series }: { series: StockDailyDownloadPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 500;
  const height = 160;
  const padLeft = 34;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 24;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const maxVal = useMemo(() => {
    let peak = 1;
    for (const pt of series) {
      if (pt.downloads > peak) peak = pt.downloads;
    }
    return peak;
  }, [series]);

  if (series.length === 0) {
    return (
      <div className="flex h-[160px] items-center justify-center text-xs text-slate-400">
        일별 추이 데이터가 없습니다.
      </div>
    );
  }

  const slotW = plotWidth / series.length;
  const barW = Math.max(2, Math.min(20, slotW * 0.65));
  const labelIndices =
    series.length <= 1
      ? [0]
      : [0, Math.floor((series.length - 1) / 2), series.length - 1];
  const activePoint =
    hoverIdx !== null && series[hoverIdx] ? series[hoverIdx] : null;

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block h-[160px] w-full"
        onMouseLeave={() => setHoverIdx(null)}
        aria-label="종목 일별 다운로드 막대 그래프"
      >
        {[0, 0.5, 1].map((ratio, idx) => {
          const val = Math.round(maxVal * ratio);
          const y = padTop + (1 - ratio) * plotHeight;
          return (
            <g key={`y-${idx}`}>
              <line
                x1={padLeft}
                y1={y}
                x2={padLeft + plotWidth}
                y2={y}
                stroke={idx === 0 ? "#cbd5e1" : "#eef2f6"}
                strokeWidth={1}
              />
              <text
                x={padLeft - 6}
                y={y + 3.5}
                textAnchor="end"
                fill="#64748b"
                fontSize={10}
                className="tabular-nums"
              >
                {formatCount(val)}
              </text>
            </g>
          );
        })}

        {series.map((pt, idx) => {
          const x = padLeft + idx * slotW + (slotW - barW) / 2;
          const barH = Math.max(
            pt.downloads > 0 ? 3 : 0,
            (pt.downloads / maxVal) * plotHeight
          );
          const y = padTop + plotHeight - barH;
          const isHovered = hoverIdx === idx;
          return (
            <g
              key={pt.date}
              onMouseEnter={() => setHoverIdx(idx)}
              className="cursor-pointer"
            >
              <rect
                x={padLeft + idx * slotW}
                y={padTop}
                width={slotW}
                height={plotHeight}
                fill="transparent"
              />
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={1.5}
                fill={isHovered ? "#175496" : "#1d68b8"}
                opacity={pt.downloads === 0 ? 0.15 : 1}
              />
            </g>
          );
        })}

        {labelIndices.map((idx, orderIdx) => {
          const pt = series[idx];
          if (!pt) return null;
          const x = padLeft + idx * slotW + slotW / 2;
          const anchor =
            orderIdx === 0
              ? "start"
              : orderIdx === labelIndices.length - 1
              ? "end"
              : "middle";
          return (
            <text
              key={`lbl-${idx}`}
              x={x}
              y={height - 6}
              textAnchor={anchor}
              fill="#64748b"
              fontSize={10}
              className="tabular-nums"
            >
              {pt.date.slice(5)}
            </text>
          );
        })}
      </svg>

      {activePoint && (
        <div className="pointer-events-none absolute right-2 top-1 rounded-md border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] shadow-sm tabular-nums">
          <span className="font-semibold text-slate-700">
            {activePoint.date}
          </span>{" "}
          ·{" "}
          <span className="font-bold text-[#1d68b8]">
            {formatCount(activePoint.downloads)}건
          </span>
        </div>
      )}
    </div>
  );
}

export default function AdminStockDetailDrawer({
  ticker,
  days,
  refreshNonce,
  onClose,
  onViewLogs,
  onUnauthorized,
}: AdminStockDetailDrawerProps) {
  const [data, setData] = useState<AdminStockDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ticker) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [ticker, onClose]);

  useEffect(() => {
    if (!ticker) {
      setData(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(
      `/api/admin/stocks/${encodeURIComponent(ticker)}?days=${encodeURIComponent(days)}`,
      {
        cache: "no-store",
        credentials: "same-origin",
      }
    )
      .then(async (res) => {
        if (res.status === 401) {
          onUnauthorized();
          return null;
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json()) as AdminStockDetailResponse;
      })
      .then((payload) => {
        if (cancelled || !payload) return;
        setData(payload);
      })
      .catch(() => {
        if (cancelled) return;
        setError("종목 상세 통계를 불러오지 못했습니다.");
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [ticker, days, refreshNonce, onUnauthorized]);

  if (!ticker) {
    return null;
  }

  const totalDevices =
    (data?.deviceTotals.desktop ?? 0) +
    (data?.deviceTotals.mobile ?? 0) +
    (data?.deviceTotals.inapp ?? 0);

  const pct = (count: number) =>
    totalDevices > 0 ? ((count / totalDevices) * 100).toFixed(1) : "0.0";

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="종목 상세 다운로드 분석"
    >
      <div
        className="flex h-full w-full flex-col bg-white shadow-2xl sm:max-w-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-bold text-slate-900">
                {data?.companyName || ticker}
              </h2>
              <span className="rounded bg-[#e8f1fb] px-2 py-0.5 text-xs font-bold text-[#1d68b8] tabular-nums">
                {ticker}
              </span>
              {data?.corpCode && (
                <span className="text-[11px] text-slate-400 tabular-nums">
                  DART {data.corpCode}
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <a
                href={`https://finance.naver.com/item/main.naver?code=${encodeURIComponent(ticker)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
              >
                <span>네이버 증권</span>
                <ExternalLink className="h-3 w-3" />
              </a>
              <button
                type="button"
                onClick={() => onViewLogs(ticker)}
                className="inline-flex items-center gap-1 rounded-md bg-[#1d68b8] px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-[#175496]"
              >
                <span>로그 탭에서 보기</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="상세 패널 닫기"
            className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {loading && !data ? (
            <div className="flex h-48 items-center justify-center text-xs text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#1d68b8]" />
              종목 상세 데이터를 불러오는 중...
            </div>
          ) : error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          ) : data ? (
            <>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div className="text-[11px] font-medium text-slate-500">
                    다운로드
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
                    {formatCount(data.downloads)}
                    <span className="ml-0.5 text-xs font-normal text-slate-500">
                      건
                    </span>
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div className="text-[11px] font-medium text-slate-500">
                    전체 점유율
                  </div>
                  <div className="mt-1 text-lg font-bold text-[#1d68b8] tabular-nums">
                    {formatPercent(data.sharePct)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div
                    className="text-[11px] font-medium text-slate-500"
                    title="프라이버시 보호를 위해 방문자 해시가 KST 날짜별로 갱신되므로, 하루 내 중복 클릭을 제외한 일별 순이용자 합계입니다."
                  >
                    순다운로드(일별)
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
                    {formatCount(data.dailyUniqueDownloaders)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div className="text-[11px] font-medium text-slate-500">
                    발생 일수
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
                    {formatCount(data.activeDays)}
                    <span className="ml-0.5 text-xs font-normal text-slate-500">
                      일
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-600 tabular-nums">
                <span>
                  최초:{" "}
                  <strong className="text-slate-800">
                    {formatKstDateTime(data.firstDownloadedAt, true)}
                  </strong>
                </span>
                <span>
                  최근:{" "}
                  <strong className="text-slate-800">
                    {formatKstDateTime(data.lastDownloadedAt, true)}
                  </strong>
                </span>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-800">
                    일별 다운로드 추이
                  </h3>
                  <span className="text-[11px] text-slate-400">
                    막대에 마우스를 올리면 건수가 표시됩니다
                  </span>
                </div>
                <StockDailyBarChart series={data.dailySeries} />
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <h3 className="text-xs font-bold text-slate-800">기기 비중</h3>
                <div className="mt-2.5 flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                  {totalDevices > 0 && (
                    <>
                      <div
                        className="bg-slate-600"
                        style={{
                          width: `${(data.deviceTotals.desktop / totalDevices) * 100}%`,
                        }}
                      />
                      <div
                        className="bg-[#1d68b8]"
                        style={{
                          width: `${(data.deviceTotals.mobile / totalDevices) * 100}%`,
                        }}
                      />
                      <div
                        className="bg-amber-500"
                        style={{
                          width: `${(data.deviceTotals.inapp / totalDevices) * 100}%`,
                        }}
                      />
                    </>
                  )}
                </div>
                <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs tabular-nums">
                  <div className="flex items-center gap-1.5 text-slate-700">
                    <span className="h-2 w-2 rounded-full bg-slate-600" />
                    <span>PC</span>
                    <strong>{formatCount(data.deviceTotals.desktop)}</strong>
                    <span className="text-slate-400">
                      ({pct(data.deviceTotals.desktop)}%)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-700">
                    <span className="h-2 w-2 rounded-full bg-[#1d68b8]" />
                    <span>모바일</span>
                    <strong>{formatCount(data.deviceTotals.mobile)}</strong>
                    <span className="text-slate-400">
                      ({pct(data.deviceTotals.mobile)}%)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-700">
                    <span className="h-2 w-2 rounded-full bg-amber-500" />
                    <span>인앱</span>
                    <strong>{formatCount(data.deviceTotals.inapp)}</strong>
                    <span className="text-slate-400">
                      ({pct(data.deviceTotals.inapp)}%)
                    </span>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-100 px-3.5 py-2.5">
                  <h3 className="text-xs font-bold text-slate-800">
                    최근 다운로드 이벤트 (최대 20건)
                  </h3>
                </div>
                <div className="max-h-64 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3.5 py-2 font-semibold">시각 (KST)</th>
                        <th className="px-3.5 py-2 font-semibold">기준일</th>
                        <th className="px-3.5 py-2 text-right font-semibold">
                          기기
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {data.recentEvents.length === 0 ? (
                        <tr>
                          <td
                            colSpan={3}
                            className="px-3.5 py-6 text-center text-slate-400"
                          >
                            선택한 기간에 다운로드 이력이 없습니다.
                          </td>
                        </tr>
                      ) : (
                        data.recentEvents.map((ev) => {
                          const badge =
                            DEVICE_LABELS[ev.deviceType] ??
                            DEVICE_LABELS.desktop;
                          return (
                            <tr key={ev.id} className="hover:bg-slate-50/70">
                              <td className="whitespace-nowrap px-3.5 py-2 text-slate-700">
                                {formatKstDateTime(ev.createdAt, true)}
                              </td>
                              <td className="px-3.5 py-2 text-slate-500">
                                {ev.statDate}
                              </td>
                              <td className="px-3.5 py-2 text-right">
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
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
