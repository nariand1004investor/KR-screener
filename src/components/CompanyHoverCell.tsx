"use client";

import * as HoverCard from "@radix-ui/react-hover-card";
import type { StockItem } from "@/types/screener";

interface CompanyHoverCellProps {
  stock: StockItem;
  description?: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

function formatRatio(val: number | null | undefined, suffix: string): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "-";
  return `${val.toFixed(2)}${suffix}`;
}

export default function CompanyHoverCell({
  stock,
  description,
  isOpen,
  onOpenChange,
}: CompanyHoverCellProps) {
  const displayCompany = stock.company || "-";
  const trimmedDescription = description?.trim() || "";
  const fsLabel =
    stock.fsType === "CFS"
      ? "연결(CFS)"
      : stock.fsType === "OFS"
      ? "별도(OFS)"
      : null;

  const metaBadges = [
    stock.market,
    fsLabel,
    stock.isFinancial
      ? stock.financialCategory
        ? `금융(${stock.financialCategory})`
        : "금융업"
      : null,
    stock.sector && stock.sector !== "-" ? stock.sector : null,
    stock.industry && stock.industry !== "-" ? stock.industry : null,
  ].filter((label): label is string => Boolean(label));

  return (
    <HoverCard.Root
      openDelay={250}
      closeDelay={100}
      open={isOpen}
      onOpenChange={onOpenChange}
    >
      <HoverCard.Trigger asChild>
        <span
          tabIndex={0}
          className={`block w-full max-w-full min-w-0 truncate cursor-default rounded px-1 py-0.5 transition-colors focus:outline-none ${
            isOpen
              ? "bg-[#e8f1fb] font-medium text-[#1d68b8]"
              : "text-slate-800 hover:text-[#1d68b8]"
          }`}
        >
          {displayCompany}
        </span>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="right"
          align="center"
          sticky="always"
          sideOffset={12}
          collisionPadding={16}
          avoidCollisions={true}
          className="hover-card-content z-50 flex h-auto max-h-[calc(100vh-32px)] w-[428px] max-w-[calc(100vw-32px)] flex-col rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_12px_36px_rgba(15,23,42,0.16)] focus:outline-none"
        >
          <div className="flex shrink-0 items-start justify-between gap-2.5">
            <h3 className="text-[14px] font-bold leading-snug text-slate-900 break-words">
              {displayCompany}
            </h3>
            <span className="shrink-0 rounded bg-[#e8f1fb] px-1.5 py-0.5 text-[11px] font-bold text-[#1d68b8] tabular-nums">
              {stock.ticker}
            </span>
          </div>

          {metaBadges.length > 0 && (
            <div className="mt-2 flex shrink-0 flex-wrap gap-1.5">
              {metaBadges.map((label, idx) => (
                <span
                  key={`${idx}-${label}`}
                  className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                >
                  {label}
                </span>
              ))}
            </div>
          )}

          {trimmedDescription && (
            <p
              data-testid="company-hover-description"
              className="mt-2.5 min-h-0 overflow-y-auto text-[12.5px] leading-relaxed text-slate-600 break-keep"
            >
              {trimmedDescription}
            </p>
          )}

          <div className="mt-3 grid shrink-0 grid-cols-2 gap-2 rounded-lg border border-slate-100 bg-slate-50/90 p-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">PBR</span>
              <span className="font-semibold text-slate-800 tabular-nums">
                {formatRatio(stock.pbr, "배")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">ROE</span>
              <span className="font-semibold text-slate-800 tabular-nums">
                {formatRatio(stock.roe, "%")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">영업이익률</span>
              <span className="font-semibold text-slate-800 tabular-nums">
                {formatRatio(stock.operatingMargin, "%")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">매출 YoY</span>
              <span className="font-semibold text-slate-800 tabular-nums">
                {typeof stock.revenueGrowthYoY === "number" &&
                Number.isFinite(stock.revenueGrowthYoY)
                  ? `${stock.revenueGrowthYoY >= 0 ? "+" : ""}${stock.revenueGrowthYoY.toFixed(1)}%`
                  : "-"}
              </span>
            </div>
          </div>

          <div
            data-testid="company-hover-footer"
            className="mt-2.5 flex shrink-0 items-center justify-between gap-2 text-[11px] leading-normal text-slate-400"
          >
            <span>
              {stock.latestYear
                ? `최근 사업보고서: ${stock.latestYear}년`
                : "재무 데이터 없음"}
            </span>
            {stock.isBalanced === true && (
              <span className="font-medium text-emerald-600">
                대차평균 검증 일치
              </span>
            )}
            {stock.isBalanced === false && (
              <span className="font-medium text-amber-600">
                대차평균 확인 필요
              </span>
            )}
          </div>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
