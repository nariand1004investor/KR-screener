"use client";

import * as HoverCard from "@radix-ui/react-hover-card";
import MetricHistoryChart from "@/components/MetricHistoryChart";
import type { FsType, MetricPoint } from "@/types/screener";

interface DividendHoverCellProps {
  ticker: string;
  company: string;
  fsType?: FsType | null;
  dividendYield: number | null | undefined;
  history: MetricPoint[] | undefined;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function DividendHoverCell({
  ticker,
  company,
  fsType,
  dividendYield,
  history,
  isOpen,
  onOpenChange,
}: DividendHoverCellProps) {
  if (
    dividendYield === null ||
    dividendYield === undefined ||
    !Number.isFinite(dividendYield) ||
    dividendYield <= 0
  ) {
    return <span className="text-slate-400">-</span>;
  }

  const yieldText = `${dividendYield.toFixed(2)}%`;
  const points = Array.isArray(history) ? history : [];

  if (points.length === 0) {
    return (
      <span className="text-slate-700 tabular-nums">{yieldText}</span>
    );
  }

  const fsLabel =
    fsType === "CFS" ? "연결(CFS)" : fsType === "OFS" ? "별도(OFS)" : null;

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
            isOpen
              ? "bg-violet-50 font-semibold text-violet-700 underline decoration-violet-600 decoration-dotted underline-offset-4"
              : "text-slate-800 border-b border-dotted border-slate-400/70 hover:bg-violet-50 hover:font-semibold hover:text-violet-700"
          }`}
        >
          {yieldText}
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
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm leading-tight">
                  <span className="font-bold text-violet-700">{ticker}</span>{" "}
                  <span className="font-semibold text-slate-900">
                    연간 현금배당 지급액 (OpenDART)
                  </span>
                </h3>
                <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[11px] font-semibold text-violet-700 tabular-nums">
                  배당수익률 {yieldText}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                현금흐름표 기준{fsLabel ? ` · ${fsLabel}` : ""} &middot; 최근{" "}
                {points.length}년 (KRW)
              </p>
            </div>
            <span className="text-[11px] font-medium text-slate-400 truncate max-w-[140px]">
              {company}
            </span>
          </div>

          <MetricHistoryChart history={points} color="#7c3aed" />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
