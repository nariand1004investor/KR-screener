"use client";

import * as HoverCard from "@radix-ui/react-hover-card";
import MetricHistoryChart from "@/components/MetricHistoryChart";
import { formatKrwAmount } from "@/lib/format";
import type { FsType, MetricPoint } from "@/types/screener";

export type MetricKey =
  | "revenue"
  | "netIncome"
  | "totalAssets"
  | "totalLiabilities";

interface MetricConfig {
  titleSuffix: string;
  subtitlePrefix: string;
  color: string;
  negativeColor?: string;
  activeClassName: string;
  hoverClassName: string;
  negativeActiveClassName?: string;
  negativeHoverClassName?: string;
}

export const METRIC_CONFIGS: Record<MetricKey, MetricConfig> = {
  revenue: {
    titleSuffix: "매출 추이",
    subtitlePrefix: "연간 사업보고서",
    color: "#1d68b8",
    activeClassName:
      "bg-[#dbeafe] font-semibold text-[#1d68b8] underline decoration-[#1d68b8] decoration-dotted underline-offset-4",
    hoverClassName:
      "text-slate-800 border-b border-dotted border-slate-400/70 hover:bg-[#dbeafe] hover:font-semibold hover:text-[#1d68b8]",
  },
  netIncome: {
    titleSuffix: "순이익 추이",
    subtitlePrefix: "연간 사업보고서",
    color: "#16a34a",
    negativeColor: "#dc2626",
    activeClassName:
      "bg-emerald-50 font-semibold text-emerald-700 underline decoration-emerald-600 decoration-dotted underline-offset-4",
    hoverClassName:
      "text-slate-800 border-b border-dotted border-slate-400/70 hover:bg-emerald-50 hover:font-semibold hover:text-emerald-700",
    negativeActiveClassName:
      "bg-red-50 font-semibold text-red-700 underline decoration-red-600 decoration-dotted underline-offset-4",
    negativeHoverClassName:
      "text-red-600 font-medium border-b border-dotted border-red-400/80 hover:bg-red-50 hover:font-semibold hover:text-red-700",
  },
  totalAssets: {
    titleSuffix: "총자산 추이",
    subtitlePrefix: "연간 기말",
    color: "#0d9488",
    activeClassName:
      "bg-teal-50 font-semibold text-teal-700 underline decoration-teal-600 decoration-dotted underline-offset-4",
    hoverClassName:
      "text-slate-800 border-b border-dotted border-slate-400/70 hover:bg-teal-50 hover:font-semibold hover:text-teal-700",
  },
  totalLiabilities: {
    titleSuffix: "총부채 추이",
    subtitlePrefix: "연간 기말",
    color: "#64748b",
    activeClassName:
      "bg-slate-100 font-semibold text-slate-700 underline decoration-slate-500 decoration-dotted underline-offset-4",
    hoverClassName:
      "text-slate-800 border-b border-dotted border-slate-400/70 hover:bg-slate-100 hover:font-semibold hover:text-slate-700",
  },
};

interface MetricHoverCellProps {
  ticker: string;
  company: string;
  fsType?: FsType | null;
  metricKey: MetricKey;
  latestValue: number | null;
  history: MetricPoint[];
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function MetricHoverCell({
  ticker,
  company,
  fsType,
  metricKey,
  latestValue,
  history,
  isOpen,
  onOpenChange,
}: MetricHoverCellProps) {
  if (latestValue === null || history.length === 0) {
    return <span className="text-slate-400">-</span>;
  }

  const config = METRIC_CONFIGS[metricKey];
  const formatted = formatKrwAmount(latestValue);
  const isNegative = latestValue < 0 && Boolean(config.negativeColor);
  const fsLabel =
    fsType === "CFS" ? "연결(CFS)" : fsType === "OFS" ? "별도(OFS)" : null;

  const activeCls =
    isNegative && config.negativeActiveClassName
      ? config.negativeActiveClassName
      : config.activeClassName;
  const hoverCls =
    isNegative && config.negativeHoverClassName
      ? config.negativeHoverClassName
      : config.hoverClassName;
  const titleAccentColor =
    isNegative && config.negativeColor ? config.negativeColor : config.color;

  return (
    <HoverCard.Root
      openDelay={150}
      closeDelay={100}
      open={isOpen}
      onOpenChange={onOpenChange}
    >
      <HoverCard.Trigger asChild>
        <span
          tabIndex={0}
          className={`inline-block cursor-default rounded px-1 py-0.5 -mx-1 tabular-nums transition-colors focus:outline-none ${
            isOpen ? activeCls : hoverCls
          }`}
        >
          {formatted}
        </span>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="left"
          align="center"
          sideOffset={14}
          collisionPadding={16}
          avoidCollisions={true}
          className="hover-card-content z-50 w-[464px] rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_12px_36px_rgba(15,23,42,0.16)] focus:outline-none"
        >
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <h3 className="text-sm leading-tight">
                <span
                  className="font-bold"
                  style={{ color: titleAccentColor }}
                >
                  {ticker}
                </span>{" "}
                <span className="font-semibold text-slate-900">
                  {config.titleSuffix}
                </span>
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                {config.subtitlePrefix}
                {fsLabel ? ` · ${fsLabel}` : ""} &middot; 최근 {history.length}
                년 (KRW)
              </p>
            </div>
            <span className="text-[11px] font-medium text-slate-400 truncate max-w-[190px]">
              {company}
            </span>
          </div>

          <MetricHistoryChart
            history={history}
            color={config.color}
            negativeColor={config.negativeColor}
          />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
