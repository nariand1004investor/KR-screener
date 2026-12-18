import type { DeviceType, StatsRangeKey } from "@/types/analytics";

export const RANGE_OPTIONS: { key: StatsRangeKey; label: string }[] = [
  { key: "1", label: "오늘" },
  { key: "7", label: "7일" },
  { key: "30", label: "30일" },
  { key: "90", label: "90일" },
  { key: "all", label: "전체" },
];

export const DEVICE_LABELS: Record<
  DeviceType,
  { label: string; className: string }
> = {
  desktop: {
    label: "PC",
    className: "bg-slate-100 text-slate-700",
  },
  mobile: {
    label: "모바일",
    className: "bg-blue-50 text-[#1d68b8]",
  },
  inapp: {
    label: "인앱",
    className: "bg-amber-50 text-amber-700",
  },
};

const INT_FMT = new Intl.NumberFormat("en-US");

export function formatCount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0";
  return INT_FMT.format(Math.max(0, Math.round(value)));
}

export function formatPercent(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0.0%";
  return `${value.toFixed(1)}%`;
}

export function formatConversionRate(
  downloads: number,
  uniqueVisitors: number
): string {
  if (!Number.isFinite(uniqueVisitors) || uniqueVisitors <= 0) return "-";
  return `${((downloads / uniqueVisitors) * 100).toFixed(1)}%`;
}

export function formatKstDateTime(
  iso: string | null | undefined,
  includeSeconds = false
): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const kst = new Date(ms + 9 * 60 * 60 * 1000);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const yyyy = kst.getUTCFullYear();
  const mm = pad2(kst.getUTCMonth() + 1);
  const dd = pad2(kst.getUTCDate());
  const hh = pad2(kst.getUTCHours());
  const min = pad2(kst.getUTCMinutes());
  if (!includeSeconds) {
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  }
  const ss = pad2(kst.getUTCSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}
