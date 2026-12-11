"use client";

import * as HoverCard from "@radix-ui/react-hover-card";
import { Loader2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatMarketCap, formatPrice } from "@/lib/format";
import type { PriceHistoryData, PriceHistoryPoint } from "@/types/screener";

const priceHistoryCache = new Map<string, PriceHistoryData>();
const inFlightPriceRequests = new Map<string, Promise<PriceHistoryData>>();
const NUMERIC_TICKER_RE = /^\d{6}$/;
const INT_FMT = new Intl.NumberFormat("en-US");

function fetchPriceHistory(ticker: string): Promise<PriceHistoryData> {
  const cached = priceHistoryCache.get(ticker);
  if (cached) {
    return Promise.resolve(cached);
  }

  const inFlight = inFlightPriceRequests.get(ticker);
  if (inFlight) {
    return inFlight;
  }

  const requestPromise = (async () => {
    const res = await fetch(
      `/api/price-history?ticker=${encodeURIComponent(ticker)}`,
      { method: "GET" }
    );
    if (!res.ok) {
      let message = "주가 이력을 불러오지 못했습니다.";
      try {
        const errPayload = (await res.json()) as { error?: string };
        if (errPayload?.error) {
          message = errPayload.error;
        }
      } catch {
        // Keep fallback error message.
      }
      throw new Error(message);
    }

    const payload = (await res.json()) as PriceHistoryData;
    if (!payload || !Array.isArray(payload.points) || payload.points.length === 0) {
      throw new Error("주가 이력 데이터가 없습니다.");
    }

    priceHistoryCache.set(ticker, payload);
    return payload;
  })().finally(() => {
    inFlightPriceRequests.delete(ticker);
  });

  inFlightPriceRequests.set(ticker, requestPromise);
  return requestPromise;
}

function formatYearMonthDot(ym: string): string {
  return ym.replace("-", ".");
}

function formatShortYearMonth(ym: string): string {
  const parts = ym.split("-");
  if (parts.length !== 2) return ym;
  return `${parts[0].slice(-2)}.${parts[1]}`;
}

function formatSignedPct(val: number): string {
  return `${val >= 0 ? "+" : ""}${val.toFixed(1)}%`;
}

function formatCommaNum(val: number): string {
  return INT_FMT.format(Math.round(val));
}

function selectXAxisTickIndices(points: PriceHistoryPoint[]): number[] {
  const len = points.length;
  if (len <= 1) return [0];
  if (len <= 5) {
    return Array.from({ length: len }, (_, i) => i);
  }

  const targetCount = 5;
  const indices: number[] = [];
  for (let i = 0; i < targetCount; i += 1) {
    const idx = Math.round((i * (len - 1)) / (targetCount - 1));
    if (indices[indices.length - 1] !== idx) {
      indices.push(idx);
    }
  }
  return indices;
}

interface PriceLineAreaSvgProps {
  data: PriceHistoryData;
}

function PriceLineAreaSvg({ data }: PriceLineAreaSvgProps) {
  const rawGradientId = useId();
  const gradientId = `price-area-${rawGradientId.replace(/:/g, "")}`;
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const { points, startPrice, highPrice, lowPrice, changePct } = data;
  const isPositive = changePct >= 0;
  const lineColor = isPositive ? "#16a34a" : "#dc2626";

  const width = 452;
  const height = 192;
  const padLeft = 8;
  const padRight = 68;
  const padTop = 14;
  const padBottom = 24;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const span = Math.max(highPrice - lowPrice, Math.max(1, highPrice * 0.1));
  const yMin = Math.max(0, lowPrice - span * 0.08);
  const yMax = highPrice + span * 0.08;
  const yRange = Math.max(1, yMax - yMin);

  const toX = (index: number) =>
    points.length > 1
      ? padLeft + (index / (points.length - 1)) * plotWidth
      : padLeft + plotWidth * 0.5;

  const toY = (value: number) =>
    padTop + ((yMax - value) / yRange) * plotHeight;

  const { linePath, areaPath, lastX, lastY } = useMemo(() => {
    const coords = points.map((pt, idx) => ({
      x: toX(idx),
      y: toY(pt.close),
    }));

    if (coords.length === 1) {
      const cx = coords[0].x;
      const cy = coords[0].y;
      const baseY = padTop + plotHeight;
      return {
        linePath: `M ${padLeft} ${cy.toFixed(2)} L ${(padLeft + plotWidth).toFixed(2)} ${cy.toFixed(2)}`,
        areaPath: `M ${padLeft} ${cy.toFixed(2)} L ${(padLeft + plotWidth).toFixed(2)} ${cy.toFixed(2)} L ${(padLeft + plotWidth).toFixed(2)} ${baseY.toFixed(2)} L ${padLeft} ${baseY.toFixed(2)} Z`,
        lastX: cx,
        lastY: cy,
      };
    }

    const lineCmds = coords
      .map(
        (c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(2)} ${c.y.toFixed(2)}`
      )
      .join(" ");
    const baseY = (padTop + plotHeight).toFixed(2);
    const first = coords[0];
    const last = coords[coords.length - 1];
    const areaCmds = `${lineCmds} L ${last.x.toFixed(2)} ${baseY} L ${first.x.toFixed(2)} ${baseY} Z`;

    return {
      linePath: lineCmds,
      areaPath: areaCmds,
      lastX: last.x,
      lastY: last.y,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, yMin, yMax]);

  const midPrice = Math.round((highPrice + lowPrice) / 2);
  const yTicks = [
    { value: highPrice, y: toY(highPrice) },
    ...(highPrice !== lowPrice ? [{ value: midPrice, y: toY(midPrice) }] : []),
    ...(highPrice !== lowPrice ? [{ value: lowPrice, y: toY(lowPrice) }] : []),
  ];

  const startY = toY(startPrice);
  const xTickIndices = useMemo(() => selectXAxisTickIndices(points), [points]);
  const showMonthOnXAxis = points.length < 24;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || points.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * width;
    if (points.length === 1) {
      setHoverIdx(0);
      return;
    }
    const clampedRatio = Math.max(
      0,
      Math.min(1, (svgX - padLeft) / Math.max(1, plotWidth))
    );
    const nearest = Math.round(clampedRatio * (points.length - 1));
    setHoverIdx(nearest);
  };

  const activePoint =
    hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const activeX = hoverIdx !== null ? toX(hoverIdx) : 0;
  const activeY = activePoint ? toY(activePoint.close) : 0;

  return (
    <div className="relative mt-2 select-none">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        className="block h-[192px] w-full overflow-visible"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
        aria-label={`${data.ticker} 월별 수정주가 차트`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={lineColor} stopOpacity={0.22} />
            <stop offset="100%" stopColor={lineColor} stopOpacity={0.01} />
          </linearGradient>
        </defs>

        {yTicks.map((tick, idx) => (
          <g key={`y-${idx}-${tick.value}`}>
            <line
              x1={padLeft}
              y1={tick.y}
              x2={padLeft + plotWidth}
              y2={tick.y}
              stroke="#eef2f6"
              strokeWidth={1}
            />
            <text
              x={padLeft + plotWidth + 6}
              y={tick.y + 3.5}
              textAnchor="start"
              fill="#64748b"
              fontSize={10.5}
              className="tabular-nums"
            >
              {formatCommaNum(tick.value)}
            </text>
          </g>
        ))}

        <line
          x1={padLeft}
          y1={padTop + plotHeight}
          x2={padLeft + plotWidth}
          y2={padTop + plotHeight}
          stroke="#e2e8f0"
          strokeWidth={1}
        />

        <line
          x1={padLeft}
          y1={startY}
          x2={padLeft + plotWidth}
          y2={startY}
          stroke="#94a3b8"
          strokeWidth={1}
          strokeDasharray="3 3"
          strokeOpacity={0.75}
        />

        <path d={areaPath} fill={`url(#${gradientId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={lineColor}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {xTickIndices.map((pointIdx, i) => {
          const pt = points[pointIdx];
          if (!pt) return null;
          const x = toX(pointIdx);
          const label = showMonthOnXAxis
            ? formatYearMonthDot(pt.date)
            : pt.date.slice(0, 4);
          const anchor =
            i === 0
              ? "start"
              : i === xTickIndices.length - 1
              ? "end"
              : "middle";
          return (
            <text
              key={`x-${pointIdx}-${pt.date}`}
              x={x}
              y={height - 6}
              textAnchor={anchor}
              fill="#64748b"
              fontSize={10.5}
              className="tabular-nums"
            >
              {label}
            </text>
          );
        })}

        {activePoint ? (
          <g>
            <line
              x1={activeX}
              y1={padTop}
              x2={activeX}
              y2={padTop + plotHeight}
              stroke="#94a3b8"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
            <circle
              cx={activeX}
              cy={activeY}
              r={3.5}
              fill={lineColor}
              stroke="#ffffff"
              strokeWidth={1.5}
            />
          </g>
        ) : (
          <circle
            cx={lastX}
            cy={lastY}
            r={3}
            fill={lineColor}
            stroke="#ffffff"
            strokeWidth={1.5}
          />
        )}
      </svg>

      {activePoint && (
        <div
          className="pointer-events-none absolute top-1 rounded-md border border-slate-200 bg-white/95 px-2 py-1 text-[11px] shadow-sm tabular-nums"
          style={{
            left: activeX > width * 0.55 ? 8 : undefined,
            right: activeX <= width * 0.55 ? 74 : undefined,
          }}
        >
          <span className="font-semibold text-slate-600">
            {formatYearMonthDot(activePoint.date)}
          </span>{" "}
          <span className="font-bold" style={{ color: lineColor }}>
            {formatPrice(activePoint.close)}
          </span>
        </div>
      )}
    </div>
  );
}

interface PriceHistoryCardProps {
  ticker: string;
  company: string;
  marketCap: number;
  price: number | null;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function PriceHistoryCard({
  ticker,
  company,
  marketCap,
  price,
  isOpen,
  onOpenChange,
}: PriceHistoryCardProps) {
  const triggerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const [fetchResult, setFetchResult] = useState<{
    ticker: string;
    data: PriceHistoryData | null;
    error: string | null;
  } | null>(null);
  const [loadingTicker, setLoadingTicker] = useState<string | null>(null);

  const isSupported =
    NUMERIC_TICKER_RE.test(ticker) && (marketCap > 0 || price !== null);

  const cachedData = isSupported ? priceHistoryCache.get(ticker) ?? null : null;
  const activeData =
    cachedData ??
    (fetchResult && fetchResult.ticker === ticker ? fetchResult.data : null);
  const activeError =
    !cachedData && fetchResult && fetchResult.ticker === ticker
      ? fetchResult.error
      : null;
  const isLoading =
    isOpen && isSupported && !activeData && !activeError && loadingTicker === ticker;

  useEffect(() => {
    if (!isOpen || !isSupported) return;
    if (priceHistoryCache.has(ticker)) return;

    let cancelled = false;
    setLoadingTicker(ticker);

    fetchPriceHistory(ticker)
      .then((loaded) => {
        if (cancelled) return;
        setFetchResult({ ticker, data: loaded, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : "주가 이력을 불러오지 못했습니다.";
        setFetchResult({ ticker, data: null, error: message });
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTicker((prev) => (prev === ticker ? null : prev));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, isSupported, ticker]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (contentRef.current?.contains(target)) return;
      onOpenChange(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onOpenChange(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onOpenChange]);

  const marketCapText = formatMarketCap(marketCap);
  const priceText = formatPrice(price);

  if (!isSupported) {
    return (
      <div>
        <div className="font-medium leading-tight text-slate-800">
          {marketCapText}
        </div>
        <div className="mt-0.5 text-[11px] leading-tight text-slate-400">
          {priceText}
        </div>
      </div>
    );
  }

  const handleTriggerClick = () => {
    const isCoarsePointer =
      typeof window !== "undefined" &&
      window.matchMedia?.("(hover: none), (pointer: coarse)").matches;
    if (isCoarsePointer) {
      onOpenChange(!isOpen);
    } else if (!isOpen) {
      onOpenChange(true);
    }
  };

  return (
    <HoverCard.Root
      openDelay={120}
      closeDelay={100}
      open={isOpen}
      onOpenChange={onOpenChange}
    >
      <HoverCard.Trigger asChild>
        <div
          ref={triggerRef}
          tabIndex={0}
          role="button"
          aria-expanded={isOpen}
          aria-label={`${company} 10개년 수정주가 추이 보기`}
          data-testid={`price-trigger-${ticker}`}
          onClick={handleTriggerClick}
          className={`group/price inline-block w-full cursor-default rounded px-1 py-0.5 -mx-1 transition-colors focus:outline-none ${
            isOpen ? "bg-[#e8f1fb]" : "hover:bg-[#e8f1fb]/70"
          }`}
        >
          <div
            className={`font-medium leading-tight transition-colors ${
              isOpen
                ? "text-[#1d68b8]"
                : "text-slate-800 group-hover/price:text-[#1d68b8]"
            }`}
          >
            {marketCapText}
          </div>
          <div className="mt-0.5 text-[11px] leading-tight">
            <span
              className={`inline-block border-b border-dotted transition-colors ${
                isOpen
                  ? "border-[#1d68b8] text-[#1d68b8] font-medium"
                  : "border-slate-400/70 text-slate-500 group-hover/price:border-[#1d68b8] group-hover/price:text-[#1d68b8]"
              }`}
            >
              {priceText}
            </span>
          </div>
        </div>
      </HoverCard.Trigger>

      <HoverCard.Portal>
        <HoverCard.Content
          ref={contentRef}
          data-testid="price-history-card"
          side="right"
          align="center"
          sticky="always"
          sideOffset={12}
          collisionPadding={16}
          avoidCollisions={true}
          className="hover-card-content z-50 flex h-auto max-h-[calc(100vh-32px)] w-[484px] max-w-[calc(100vw-32px)] flex-col rounded-xl border border-slate-200/90 bg-white p-4 text-left shadow-[0_12px_36px_rgba(15,23,42,0.16)] focus:outline-none"
        >
          <div className="flex shrink-0 items-start justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="truncate text-sm font-bold leading-snug text-slate-900">
                  {company}
                </h3>
                <span className="shrink-0 rounded bg-[#e8f1fb] px-1.5 py-0.5 text-[11px] font-bold text-[#1d68b8] tabular-nums">
                  {ticker}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {activeData
                  ? `${formatYearMonthDot(activeData.startDate)} ~ ${formatYearMonthDot(activeData.endDate)} · ${activeData.points.length}개월`
                  : "최근 10개년 월별 수정주가 추이"}
              </p>
            </div>
            <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              수정주가
            </span>
          </div>

          {activeData ? (
            <>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 rounded-lg border border-slate-100 bg-slate-50/90 px-2.5 py-2 text-[11.5px] tabular-nums">
                <div className="flex items-center gap-1">
                  <span className="text-slate-500">종가</span>
                  <span className="font-bold text-slate-900">
                    {formatPrice(activeData.endPrice)}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-slate-500">기간</span>
                  <span
                    className={`font-bold ${
                      activeData.changePct >= 0
                        ? "text-emerald-600"
                        : "text-rose-600"
                    }`}
                  >
                    {formatSignedPct(activeData.changePct)}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-slate-500">CAGR</span>
                  <span
                    className={`font-semibold ${
                      activeData.cagrPct === null
                        ? "text-slate-500"
                        : activeData.cagrPct >= 0
                        ? "text-emerald-600"
                        : "text-rose-600"
                    }`}
                  >
                    {activeData.cagrPct === null
                      ? "-"
                      : formatSignedPct(activeData.cagrPct)}
                  </span>
                </div>
                <div className="flex items-center gap-1 text-slate-600">
                  <span className="text-slate-400">최고</span>
                  <span className="font-medium text-slate-800">
                    {formatCommaNum(activeData.highPrice)}
                  </span>
                  <span className="text-[10.5px] text-slate-400">
                    ({formatShortYearMonth(activeData.highDate)})
                  </span>
                </div>
                <div className="flex items-center gap-1 text-slate-600">
                  <span className="text-slate-400">최저</span>
                  <span className="font-medium text-slate-800">
                    {formatCommaNum(activeData.lowPrice)}
                  </span>
                  <span className="text-[10.5px] text-slate-400">
                    ({formatShortYearMonth(activeData.lowDate)})
                  </span>
                </div>
              </div>

              <PriceLineAreaSvg data={activeData} />
            </>
          ) : activeError ? (
            <div className="mt-3 flex h-[140px] flex-col items-center justify-center rounded-lg border border-slate-100 bg-slate-50/70 px-4 text-center text-xs text-slate-500">
              <p>{activeError}</p>
            </div>
          ) : (
            <div className="mt-2.5 space-y-2.5">
              <div className="h-9 animate-pulse rounded-lg bg-slate-100" />
              <div className="flex h-[180px] flex-col items-center justify-center gap-2 rounded-lg border border-slate-100 bg-slate-50/60 text-xs text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-[#1d68b8]" />
                <span>수정주가 이력을 불러오는 중...</span>
              </div>
            </div>
          )}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
