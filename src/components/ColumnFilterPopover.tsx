"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Search, X } from "lucide-react";

export type CategoryFilterKey = "market" | "sector" | "industry";

export type NumericFilterKey =
  | "marketCap"
  | "per"
  | "dividendYield"
  | "revenue"
  | "netIncome"
  | "totalAssets"
  | "totalLiabilities";

export type FilterableColumnKey = CategoryFilterKey | NumericFilterKey;

export const UNCLASSIFIED_LABEL = "(미분류)";

export interface CategoryOption {
  value: string;
  count: number;
}

export interface NumericRangeFilter {
  min?: number;
  max?: number;
  strictMin?: boolean;
  strictMax?: boolean;
  requirePositiveOnly?: boolean;
  presetLabel?: string;
}

export interface NumericPreset {
  label: string;
  filter: NumericRangeFilter;
}

export interface NumericFilterMeta {
  label: string;
  unitLabel: string;
  unitSuffix: string;
  minPlaceholder: string;
  maxPlaceholder: string;
  note?: string;
  presets: NumericPreset[];
}

export const NUMERIC_FILTER_META: Record<NumericFilterKey, NumericFilterMeta> = {
  marketCap: {
    label: "시가총액",
    unitLabel: "억 원",
    unitSuffix: "억",
    minPlaceholder: "예: 1000",
    maxPlaceholder: "제한 없음",
    presets: [
      { label: "1,000억+", filter: { min: 1000, presetLabel: "1,000억+" } },
      { label: "1조+", filter: { min: 10000, presetLabel: "1조+" } },
      { label: "10조+", filter: { min: 100000, presetLabel: "10조+" } },
    ],
  },
  per: {
    label: "PER",
    unitLabel: "배",
    unitSuffix: "배",
    minPlaceholder: "예: 5",
    maxPlaceholder: "예: 25",
    note: "최소/최대 입력 시 직전 연간 적자·결측 종목은 제외됩니다.",
    presets: [
      { label: "10배 이하", filter: { max: 10, presetLabel: "~10배" } },
      { label: "15배 이하", filter: { max: 15, presetLabel: "~15배" } },
      { label: "25배 이하", filter: { max: 25, presetLabel: "~25배" } },
      {
        label: "흑자만(PER 존재)",
        filter: { requirePositiveOnly: true, presetLabel: "흑자만" },
      },
    ],
  },
  dividendYield: {
    label: "배당률",
    unitLabel: "%",
    unitSuffix: "%",
    minPlaceholder: "예: 1.5",
    maxPlaceholder: "예: 10",
    presets: [
      {
        label: "배당 있음(>0%)",
        filter: { min: 0, strictMin: true, presetLabel: "배당 있음" },
      },
      { label: "1% 이상", filter: { min: 1, presetLabel: "1% 이상" } },
      { label: "2% 이상", filter: { min: 2, presetLabel: "2% 이상" } },
      { label: "4% 이상", filter: { min: 4, presetLabel: "4% 이상" } },
    ],
  },
  revenue: {
    label: "매출액",
    unitLabel: "억 원",
    unitSuffix: "억",
    minPlaceholder: "예: 1000",
    maxPlaceholder: "제한 없음",
    note: "직전 연간 사업보고서 기준 원화 금액(억 원)으로 비교합니다.",
    presets: [
      { label: "1,000억+", filter: { min: 1000, presetLabel: "1,000억+" } },
      { label: "1조+", filter: { min: 10000, presetLabel: "1조+" } },
    ],
  },
  netIncome: {
    label: "순이익",
    unitLabel: "억 원",
    unitSuffix: "억",
    minPlaceholder: "예: 0",
    maxPlaceholder: "제한 없음",
    note: "직전 연간 사업보고서 기준 당기순이익(억 원)입니다.",
    presets: [
      {
        label: "흑자(>0)",
        filter: { min: 0, strictMin: true, presetLabel: "흑자" },
      },
      {
        label: "적자(<0)",
        filter: { max: 0, strictMax: true, presetLabel: "적자" },
      },
      { label: "1,000억+", filter: { min: 1000, presetLabel: "1,000억+" } },
    ],
  },
  totalAssets: {
    label: "총자산",
    unitLabel: "억 원",
    unitSuffix: "억",
    minPlaceholder: "예: 1000",
    maxPlaceholder: "제한 없음",
    note: "직전 연간 기말 재무상태표 기준 자산총계(억 원)입니다.",
    presets: [
      { label: "1,000억+", filter: { min: 1000, presetLabel: "1,000억+" } },
      { label: "1조+", filter: { min: 10000, presetLabel: "1조+" } },
    ],
  },
  totalLiabilities: {
    label: "총부채",
    unitLabel: "억 원",
    unitSuffix: "억",
    minPlaceholder: "예: 1000",
    maxPlaceholder: "제한 없음",
    note: "직전 연간 기말 재무상태표 기준 부채총계(억 원)입니다.",
    presets: [
      { label: "1,000억+", filter: { min: 1000, presetLabel: "1,000억+" } },
      { label: "1조+", filter: { min: 10000, presetLabel: "1조+" } },
    ],
  },
};

const CATEGORY_LABELS: Record<CategoryFilterKey, string> = {
  market: "시장",
  sector: "섹터",
  industry: "산업",
};

export function isCategoryFilterKey(
  key: FilterableColumnKey
): key is CategoryFilterKey {
  return key === "market" || key === "sector" || key === "industry";
}

function isSameNumericFilter(
  a: NumericRangeFilter | undefined,
  b: NumericRangeFilter
): boolean {
  if (!a) return false;
  return (
    a.min === b.min &&
    a.max === b.max &&
    Boolean(a.strictMin) === Boolean(b.strictMin) &&
    Boolean(a.strictMax) === Boolean(b.strictMax) &&
    Boolean(a.requirePositiveOnly) === Boolean(b.requirePositiveOnly)
  );
}

interface ColumnFilterPopoverProps {
  colKey: FilterableColumnKey;
  top: number;
  left: number;
  categoryOptions?: CategoryOption[];
  selectedValues?: string[];
  numericFilter?: NumericRangeFilter;
  onChangeCategory: (colKey: CategoryFilterKey, next: string[] | undefined) => void;
  onChangeNumeric: (
    colKey: NumericFilterKey,
    next: NumericRangeFilter | undefined
  ) => void;
  onClose: () => void;
}

export default function ColumnFilterPopover({
  colKey,
  top,
  left,
  categoryOptions = [],
  selectedValues,
  numericFilter,
  onChangeCategory,
  onChangeNumeric,
  onClose,
}: ColumnFilterPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [optionQuery, setOptionQuery] = useState("");
  const [minText, setMinText] = useState("");
  const [maxText, setMaxText] = useState("");

  const isCategory = isCategoryFilterKey(colKey);

  useEffect(() => {
    setOptionQuery("");
    setMinText(
      numericFilter?.min !== undefined && !numericFilter.strictMin
        ? String(numericFilter.min)
        : numericFilter?.strictMin && numericFilter.min !== undefined
        ? String(numericFilter.min)
        : ""
    );
    setMaxText(
      numericFilter?.max !== undefined ? String(numericFilter.max) : ""
    );
    // Sync inputs cleanly when switching between opened columns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colKey]);

  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (popoverRef.current?.contains(target)) return;
      if (target?.closest?.("[data-filter-trigger]")) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const filteredCategoryOptions = useMemo(() => {
    if (!isCategory) return [];
    const q = optionQuery.trim().toLowerCase();
    if (!q) return categoryOptions;
    return categoryOptions.filter((opt) =>
      opt.value.toLowerCase().includes(q)
    );
  }, [isCategory, categoryOptions, optionQuery]);

  if (isCategory) {
    const allValues = categoryOptions.map((o) => o.value);
    const activeSet = new Set(
      selectedValues === undefined ? allValues : selectedValues
    );
    const title = CATEGORY_LABELS[colKey];
    const hasFilter = selectedValues !== undefined;

    const commitSet = (nextSet: Set<string>) => {
      if (nextSet.size >= categoryOptions.length) {
        onChangeCategory(colKey, undefined);
      } else {
        onChangeCategory(colKey, Array.from(nextSet));
      }
    };

    const handleToggleValue = (val: string) => {
      const next = new Set(activeSet);
      if (next.has(val)) {
        next.delete(val);
      } else {
        next.add(val);
      }
      commitSet(next);
    };

    const handleSelectAllVisible = () => {
      if (!optionQuery.trim()) {
        onChangeCategory(colKey, undefined);
        return;
      }
      const next = new Set(activeSet);
      for (const opt of filteredCategoryOptions) {
        next.add(opt.value);
      }
      commitSet(next);
    };

    const handleClearAllVisible = () => {
      if (!optionQuery.trim()) {
        onChangeCategory(colKey, []);
        return;
      }
      const next = new Set(activeSet);
      for (const opt of filteredCategoryOptions) {
        next.delete(opt.value);
      }
      commitSet(next);
    };

    return (
      <div
        ref={popoverRef}
        role="dialog"
        aria-label={`${title} 필터`}
        data-filter-popover={colKey}
        style={{ top, left }}
        className="fixed z-40 w-[280px] overflow-hidden rounded-xl border border-slate-200 bg-white text-xs shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5">
            <span className="font-bold text-slate-900">{title} 필터</span>
            {hasFilter && (
              <span className="rounded bg-[#e8f1fb] px-1.5 py-0.5 text-[10px] font-semibold text-[#1d68b8] tabular-nums">
                {activeSet.size}/{categoryOptions.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="필터 닫기"
            className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-2 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={optionQuery}
              onChange={(e) => setOptionQuery(e.target.value)}
              placeholder="항목 검색..."
              aria-label={`${title} 항목 검색`}
              autoFocus
              className="w-full rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
            />
            {optionQuery && (
              <button
                type="button"
                onClick={() => setOptionQuery("")}
                aria-label="항목 검색 지우기"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleSelectAllVisible}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-700 hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
              >
                전체 선택
              </button>
              <button
                type="button"
                onClick={handleClearAllVisible}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-700 hover:border-red-300 hover:bg-red-50 hover:text-red-700"
              >
                전체 해제
              </button>
            </div>
            <span className="text-slate-400 tabular-nums">
              {filteredCategoryOptions.length.toLocaleString()}개 항목
            </span>
          </div>

          <div className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-slate-100 p-1">
            {filteredCategoryOptions.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-slate-400">
                일치하는 항목이 없습니다.
              </p>
            ) : (
              filteredCategoryOptions.map((opt) => {
                const checked = activeSet.has(opt.value);
                return (
                  <label
                    key={opt.value}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 transition-colors hover:bg-[#f1f6fc]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleValue(opt.value)}
                        className="sr-only"
                      />
                      <span
                        aria-hidden="true"
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-colors ${
                          checked
                            ? "border-[#1d68b8] bg-[#1d68b8] text-white"
                            : "border-slate-300 bg-white"
                        }`}
                      >
                        {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                      </span>
                      <span
                        className={`truncate ${
                          checked ? "font-medium text-slate-800" : "text-slate-500"
                        }`}
                        title={opt.value}
                      >
                        {opt.value}
                      </span>
                    </span>
                    <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">
                      ({opt.count.toLocaleString()})
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-3.5 py-2">
          <button
            type="button"
            disabled={!hasFilter}
            onClick={() => onChangeCategory(colKey, undefined)}
            className="text-[11px] font-medium text-slate-600 hover:text-[#1d68b8] disabled:cursor-not-allowed disabled:opacity-40"
          >
            이 열 초기화
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#1d68b8] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#175496]"
          >
            닫기
          </button>
        </div>
      </div>
    );
  }

  const meta = NUMERIC_FILTER_META[colKey];
  const hasFilter = Boolean(numericFilter);

  const parseBound = (raw: string): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "-" || trimmed === "." || trimmed === "-.") {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  };

  const applyManualInputs = (nextMinRaw: string, nextMaxRaw: string) => {
    const minVal = parseBound(nextMinRaw);
    const maxVal = parseBound(nextMaxRaw);
    if (minVal === undefined && maxVal === undefined) {
      onChangeNumeric(colKey, undefined);
      return;
    }
    onChangeNumeric(colKey, {
      ...(minVal !== undefined ? { min: minVal } : {}),
      ...(maxVal !== undefined ? { max: maxVal } : {}),
    });
  };

  const handlePresetClick = (preset: NumericPreset) => {
    if (isSameNumericFilter(numericFilter, preset.filter)) {
      setMinText("");
      setMaxText("");
      onChangeNumeric(colKey, undefined);
      return;
    }
    setMinText(
      preset.filter.min !== undefined ? String(preset.filter.min) : ""
    );
    setMaxText(
      preset.filter.max !== undefined ? String(preset.filter.max) : ""
    );
    onChangeNumeric(colKey, { ...preset.filter });
  };

  const handleResetNumeric = () => {
    setMinText("");
    setMaxText("");
    onChangeNumeric(colKey, undefined);
  };

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`${meta.label} 숫자 필터`}
      data-filter-popover={colKey}
      style={{ top, left }}
      className="fixed z-40 w-[276px] overflow-hidden rounded-xl border border-slate-200 bg-white text-xs shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <span className="font-bold text-slate-900">{meta.label} 필터</span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
            단위: {meta.unitLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="필터 닫기"
          className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="space-y-3 p-3.5">
        <div>
          <p className="mb-1.5 text-[11px] font-semibold text-slate-500">
            빠른 조건 프리셋
          </p>
          <div className="flex flex-wrap gap-1.5">
            {meta.presets.map((preset) => {
              const active = isSameNumericFilter(numericFilter, preset.filter);
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => handlePresetClick(preset)}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "border-[#1d68b8] bg-[#1d68b8] text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <p className="mb-1.5 text-[11px] font-semibold text-slate-500">
            직접 범위 입력 ({meta.unitLabel})
          </p>
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
            <div>
              <label
                htmlFor={`filter-min-${colKey}`}
                className="mb-0.5 block text-[10px] text-slate-400"
              >
                최소 (이상)
              </label>
              <input
                id={`filter-min-${colKey}`}
                type="text"
                inputMode="decimal"
                value={minText}
                onChange={(e) => {
                  const val = e.target.value;
                  setMinText(val);
                  applyManualInputs(val, maxText);
                }}
                placeholder={meta.minPlaceholder}
                className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
              />
            </div>
            <span className="mt-4 text-slate-400">~</span>
            <div>
              <label
                htmlFor={`filter-max-${colKey}`}
                className="mb-0.5 block text-[10px] text-slate-400"
              >
                최대 (이하)
              </label>
              <input
                id={`filter-max-${colKey}`}
                type="text"
                inputMode="decimal"
                value={maxText}
                onChange={(e) => {
                  const val = e.target.value;
                  setMaxText(val);
                  applyManualInputs(minText, val);
                }}
                placeholder={meta.maxPlaceholder}
                className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 tabular-nums placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
              />
            </div>
          </div>
        </div>

        {meta.note && (
          <p className="text-[10.5px] leading-snug text-slate-400">
            {meta.note}
          </p>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-3.5 py-2">
        <button
          type="button"
          disabled={!hasFilter}
          onClick={handleResetNumeric}
          className="text-[11px] font-medium text-slate-600 hover:text-[#1d68b8] disabled:cursor-not-allowed disabled:opacity-40"
        >
          이 열 초기화
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md bg-[#1d68b8] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#175496]"
        >
          닫기
        </button>
      </div>
    </div>
  );
}
