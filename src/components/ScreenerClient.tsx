"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  BookOpen,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  EyeOff,
  FileJson,
  FileSpreadsheet,
  FileText,
  Filter,
  Landmark,
  Loader2,
  RotateCcw,
  Search,
  StickyNote,
  Upload,
  X,
} from "lucide-react";
import ColumnFilterPopover, {
  isCategoryFilterKey,
  NUMERIC_FILTER_META,
  UNCLASSIFIED_LABEL,
  type CategoryFilterKey,
  type CategoryOption,
  type FilterableColumnKey,
  type NumericFilterKey,
  type NumericRangeFilter,
} from "@/components/ColumnFilterPopover";
import CompanyHoverCell from "@/components/CompanyHoverCell";
import DividendHoverCell from "@/components/DividendHoverCell";
import MetricHoverCell, { type MetricKey } from "@/components/MetricHoverCell";
import PriceHistoryCard from "@/components/PriceHistoryCard";
import TickerNotePopover from "@/components/TickerNotePopover";
import { formatUpdatedAt } from "@/lib/format";
import {
  deleteTickerNote,
  downloadNotesBackup,
  formatNoteDate,
  loadNotesFromStorage,
  mergeNotes,
  NOTE_STATUS_LABELS,
  NOTES_STORAGE_KEY,
  normalizeTickerKey,
  parseNotesBackupJson,
  saveNotesToStorage,
  upsertTickerNote,
  type NotesMap,
  type NoteStatus,
} from "@/lib/notes";
import type { AdminSummaryResponse } from "@/types/analytics";
import type {
  CompanyDescriptionsData,
  ScreenerData,
  StockItem,
} from "@/types/screener";

type SortKey =
  | "marketCap"
  | "per"
  | "dividendYield"
  | "latestRevenue"
  | "latestNetIncome"
  | "latestTotalAssets"
  | "latestTotalLiabilities";

type SortDir = "asc" | "desc";

interface SortConfig {
  key: SortKey;
  dir: SortDir;
}

const DEFAULT_SORT: SortConfig = { key: "marketCap", dir: "desc" };
const HEADER_METRIC_TOOLTIP = "직전 사업보고서(OpenDART) 기준 · 매일 시총 반영 자동 갱신";

function getSortableValue(stock: StockItem, key: SortKey): number | null {
  if (key === "marketCap") {
    return Number.isFinite(stock.marketCap) && stock.marketCap > 0
      ? stock.marketCap
      : null;
  }
  if (key === "per") {
    const val = stock.per;
    return typeof val === "number" && Number.isFinite(val) && val > 0
      ? val
      : null;
  }
  if (key === "dividendYield") {
    const val = stock.dividendYield;
    return typeof val === "number" && Number.isFinite(val) && val > 0
      ? val
      : null;
  }
  const raw = stock[key];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

function formatPerCell(
  per: number | null | undefined,
  latestNetIncome: number | null
) {
  if (typeof per !== "number" || !Number.isFinite(per) || per <= 0) {
    return {
      text: "-",
      isNull: true,
      title:
        latestNetIncome !== null && latestNetIncome <= 0
          ? "직전 연간 적자"
          : undefined,
    };
  }
  if (per > 999) {
    return {
      text: "999+",
      isNull: false,
      title: `실제 PER: ${per.toFixed(1)}배`,
    };
  }
  return {
    text: `${per.toFixed(1)}배`,
    isNull: false,
    title: undefined,
  };
}

interface ScreenerClientProps {
  initialData?: ScreenerData | null;
}

const PAGE_SIZE = 50;
const LOADING_SKELETON_ROWS = Array.from({ length: 15 }, (_, idx) => idx);
const COL_WIDTHS_STORAGE_KEY = "kr_screener_col_widths_v1";

function getCategoryDisplayValue(
  stock: StockItem,
  colKey: CategoryFilterKey
): string {
  let raw = "-";
  if (colKey === "market") raw = stock.market;
  else if (colKey === "sector") raw = stock.sector;
  else raw = stock.industry;
  const cleaned = (raw || "").trim();
  return !cleaned || cleaned === "-" ? UNCLASSIFIED_LABEL : cleaned;
}

const NUMERIC_FINANCIAL_STOCK_KEY: Record<
  "revenue" | "netIncome" | "totalAssets" | "totalLiabilities",
  | "latestRevenue"
  | "latestNetIncome"
  | "latestTotalAssets"
  | "latestTotalLiabilities"
> = {
  revenue: "latestRevenue",
  netIncome: "latestNetIncome",
  totalAssets: "latestTotalAssets",
  totalLiabilities: "latestTotalLiabilities",
};

function getNumericFilterValue(
  stock: StockItem,
  colKey: NumericFilterKey
): number | null {
  if (colKey === "marketCap") {
    return Number.isFinite(stock.marketCap) && stock.marketCap > 0
      ? stock.marketCap / 1e8
      : null;
  }
  if (colKey === "per") {
    const val = stock.per;
    return typeof val === "number" && Number.isFinite(val) && val > 0
      ? val
      : null;
  }
  if (colKey === "dividendYield") {
    const val = stock.dividendYield;
    return typeof val === "number" && Number.isFinite(val) && val > 0
      ? val
      : null;
  }
  const raw = stock[NUMERIC_FINANCIAL_STOCK_KEY[colKey]];
  return typeof raw === "number" && Number.isFinite(raw) ? raw / 1e8 : null;
}

function matchesNumericFilter(
  val: number | null,
  filter: NumericRangeFilter
): boolean {
  if (val === null) return false;
  if (filter.requirePositiveOnly) return val > 0;
  if (filter.min !== undefined) {
    if (filter.strictMin ? !(val > filter.min) : !(val >= filter.min)) {
      return false;
    }
  }
  if (filter.max !== undefined) {
    if (filter.strictMax ? !(val < filter.max) : !(val <= filter.max)) {
      return false;
    }
  }
  return true;
}

function formatKrwBound(val: number, unitSuffix: string): string {
  if (unitSuffix === "억" && Math.abs(val) >= 10000) {
    const jo = Number((val / 10000).toFixed(1));
    return `${jo.toLocaleString("en-US")}조`;
  }
  return `${val.toLocaleString("en-US")}${unitSuffix}`;
}

function formatNumericChipLabel(
  colKey: NumericFilterKey,
  filter: NumericRangeFilter
): string {
  const meta = NUMERIC_FILTER_META[colKey];
  if (filter.presetLabel) {
    return `${meta.label}: ${filter.presetLabel}`;
  }
  const hasMin = filter.min !== undefined;
  const hasMax = filter.max !== undefined;
  if (hasMin && hasMax) {
    return `${meta.label}: ${formatKrwBound(
      filter.min!,
      meta.unitSuffix
    )}~${formatKrwBound(filter.max!, meta.unitSuffix)}`;
  }
  if (hasMin) {
    return `${meta.label}: ${formatKrwBound(filter.min!, meta.unitSuffix)} 이상`;
  }
  if (hasMax) {
    return `${meta.label}: ~${formatKrwBound(filter.max!, meta.unitSuffix)}`;
  }
  return meta.label;
}

type ColumnKey =
  | "rank"
  | "ticker"
  | "company"
  | "marketCap"
  | "per"
  | "dividendYield"
  | "market"
  | "sector"
  | "industry"
  | "revenue"
  | "netIncome"
  | "totalAssets"
  | "totalLiabilities"
  | "actions";

const COLUMN_ORDER: ColumnKey[] = [
  "rank",
  "ticker",
  "company",
  "marketCap",
  "per",
  "dividendYield",
  "market",
  "sector",
  "industry",
  "revenue",
  "netIncome",
  "totalAssets",
  "totalLiabilities",
  "actions",
];

const COLUMN_CONFIG: Record<
  ColumnKey,
  { label: string; defaultWidth: number; minWidth: number; maxWidth: number }
> = {
  rank: { label: "순위", defaultWidth: 42, minWidth: 38, maxWidth: 96 },
  ticker: { label: "종목코드", defaultWidth: 68, minWidth: 60, maxWidth: 140 },
  company: { label: "기업명", defaultWidth: 224, minWidth: 130, maxWidth: 480 },
  marketCap: { label: "시가총액", defaultWidth: 94, minWidth: 82, maxWidth: 180 },
  per: { label: "PER", defaultWidth: 72, minWidth: 62, maxWidth: 140 },
  dividendYield: {
    label: "배당률",
    defaultWidth: 78,
    minWidth: 70,
    maxWidth: 140,
  },
  market: { label: "시장", defaultWidth: 72, minWidth: 64, maxWidth: 140 },
  sector: { label: "섹터", defaultWidth: 94, minWidth: 72, maxWidth: 180 },
  industry: { label: "산업", defaultWidth: 164, minWidth: 100, maxWidth: 380 },
  revenue: { label: "매출액", defaultWidth: 94, minWidth: 80, maxWidth: 180 },
  netIncome: { label: "순이익", defaultWidth: 94, minWidth: 80, maxWidth: 180 },
  totalAssets: { label: "총자산", defaultWidth: 94, minWidth: 80, maxWidth: 180 },
  totalLiabilities: {
    label: "총부채",
    defaultWidth: 94,
    minWidth: 80,
    maxWidth: 180,
  },
  actions: { label: "재무제표", defaultWidth: 74, minWidth: 68, maxWidth: 120 },
};

const DEFAULT_COL_WIDTHS: Record<ColumnKey, number> = {
  rank: COLUMN_CONFIG.rank.defaultWidth,
  ticker: COLUMN_CONFIG.ticker.defaultWidth,
  company: COLUMN_CONFIG.company.defaultWidth,
  marketCap: COLUMN_CONFIG.marketCap.defaultWidth,
  per: COLUMN_CONFIG.per.defaultWidth,
  dividendYield: COLUMN_CONFIG.dividendYield.defaultWidth,
  market: COLUMN_CONFIG.market.defaultWidth,
  sector: COLUMN_CONFIG.sector.defaultWidth,
  industry: COLUMN_CONFIG.industry.defaultWidth,
  revenue: COLUMN_CONFIG.revenue.defaultWidth,
  netIncome: COLUMN_CONFIG.netIncome.defaultWidth,
  totalAssets: COLUMN_CONFIG.totalAssets.defaultWidth,
  totalLiabilities: COLUMN_CONFIG.totalLiabilities.defaultWidth,
  actions: COLUMN_CONFIG.actions.defaultWidth,
};

function clampColWidth(colKey: ColumnKey, rawWidth: number): number {
  const { minWidth, maxWidth } = COLUMN_CONFIG[colKey];
  return Math.max(minWidth, Math.min(maxWidth, Math.round(rawWidth)));
}

function getPageNumbers(current: number, total: number): (number | "ellipsis")[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: (number | "ellipsis")[] = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);

  if (left > 2) pages.push("ellipsis");
  for (let p = left; p <= right; p += 1) {
    pages.push(p);
  }
  if (right < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

type NoteFilterMode = "all" | "watch" | "hold" | "hasMemo";
type QuotaStatus = "loading" | "ready" | "error";

interface DownloadQuotaState {
  limit: number;
  used: number;
  remaining: number;
  resetAt: string;
}

function detectMobileDownloadEnv(): { isMobile: boolean; isInApp: boolean } {
  if (typeof navigator === "undefined") {
    return { isMobile: false, isInApp: false };
  }
  const ua = navigator.userAgent || "";
  const isInApp = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line/i.test(ua);
  const isMobile =
    isInApp || /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  return { isMobile, isInApp };
}

export default function ScreenerClient({
  initialData = null,
}: ScreenerClientProps = {}) {
  const [data, setData] = useState<ScreenerData | null>(initialData);
  const [descriptions, setDescriptions] = useState<Record<string, string>>(
    {}
  );
  const [isLoadingData, setIsLoadingData] = useState<boolean>(
    initialData === null
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortConfig, setSortConfig] = useState<SortConfig>(DEFAULT_SORT);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [activeHoverKey, setActiveHoverKey] = useState<string | null>(null);
  const [reportMenu, setReportMenu] = useState<{
    ticker: string;
    corpCode: string;
    company: string;
    top: number;
    left: number;
  } | null>(null);
  const [downloadQuota, setDownloadQuota] =
    useState<DownloadQuotaState | null>(null);
  const [quotaStatus, setQuotaStatus] = useState<QuotaStatus>("loading");
  const [adminSummary, setAdminSummary] = useState<AdminSummaryResponse | null>(
    null
  );
  const [downloadingTickers, setDownloadingTickers] = useState<Set<string>>(
    () => new Set()
  );
  const [colWidths, setColWidths] = useState<Record<ColumnKey, number>>(
    () => ({ ...DEFAULT_COL_WIDTHS })
  );
  const [resizingCol, setResizingCol] = useState<ColumnKey | null>(null);
  const [categoryFilters, setCategoryFilters] = useState<
    Partial<Record<CategoryFilterKey, string[]>>
  >({});
  const [numericFilters, setNumericFilters] = useState<
    Partial<Record<NumericFilterKey, NumericRangeFilter>>
  >({});
  const [openFilter, setOpenFilter] = useState<{
    colKey: FilterableColumnKey;
    top: number;
    left: number;
  } | null>(null);
  const [notes, setNotes] = useState<NotesMap>({});
  const [noteFilter, setNoteFilter] = useState<NoteFilterMode>("all");
  const [hidePassed, setHidePassed] = useState(false);
  const [openNote, setOpenNote] = useState<{
    ticker: string;
    company: string;
    top: number;
    left: number;
  } | null>(null);
  const [hoveredNotePreview, setHoveredNotePreview] = useState<{
    ticker: string;
    top: number;
    left: number;
  } | null>(null);
  const [isBackupMenuOpen, setIsBackupMenuOpen] = useState(false);
  const [toast, setToast] = useState<{
    type: "error" | "success";
    message: string;
  } | null>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const reportMenuRef = useRef<HTMLDivElement>(null);
  const backupMenuRef = useRef<HTMLDivElement>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quotaRefreshTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const pendingMobileSyncRef = useRef<boolean>(false);
  const visitRecordedRef = useRef<boolean>(false);
  const colWidthsRef = useRef<Record<ColumnKey, number>>(colWidths);
  const suppressSortUntilRef = useRef<number>(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    colWidthsRef.current = colWidths;
  }, [colWidths]);

  useEffect(() => {
    try {
      const savedWidthsRaw = window.localStorage.getItem(COL_WIDTHS_STORAGE_KEY);
      if (savedWidthsRaw) {
        const parsed = JSON.parse(savedWidthsRaw) as Partial<
          Record<ColumnKey, unknown>
        >;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const next = { ...DEFAULT_COL_WIDTHS };
          for (const key of COLUMN_ORDER) {
            const v = parsed[key];
            if (typeof v === "number" && Number.isFinite(v)) {
              next[key] = clampColWidth(key, v);
            }
          }
          setColWidths(next);
          colWidthsRef.current = next;
        }
      }
    } catch {
      // Ignore malformed or restricted localStorage values.
    }
    setNotes(loadNotesFromStorage());
    const handleStorageSync = (e: StorageEvent) => {
      if (e.key === null || e.key === NOTES_STORAGE_KEY) {
        setNotes(loadNotesFromStorage());
      }
    };
    window.addEventListener("storage", handleStorageSync);

    return () => {
      window.removeEventListener("storage", handleStorageSync);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      for (const timerId of quotaRefreshTimersRef.current) {
        clearTimeout(timerId);
      }
      quotaRefreshTimersRef.current = [];
      dragCleanupRef.current?.();
    };
  }, []);

  const refreshQuota = useCallback(async (signal?: AbortSignal) => {
    setQuotaStatus((prev) => (prev === "ready" ? "ready" : "loading"));
    try {
      const res = await fetch("/api/financials/quota", {
        cache: "no-store",
        credentials: "same-origin",
        signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const payload = (await res.json()) as Partial<DownloadQuotaState> | null;
      if (
        payload &&
        typeof payload.limit === "number" &&
        Number.isFinite(payload.limit) &&
        payload.limit > 0 &&
        typeof payload.remaining === "number" &&
        Number.isFinite(payload.remaining)
      ) {
        const clampedRemaining = Math.max(
          0,
          Math.min(payload.limit, payload.remaining)
        );
        setDownloadQuota({
          limit: payload.limit,
          used:
            typeof payload.used === "number" && Number.isFinite(payload.used)
              ? Math.max(0, Math.min(payload.limit, payload.used))
              : Math.max(0, payload.limit - clampedRemaining),
          remaining: clampedRemaining,
          resetAt: typeof payload.resetAt === "string" ? payload.resetAt : "",
        });
        setQuotaStatus("ready");
      } else {
        setQuotaStatus((prev) => (prev === "ready" ? "ready" : "error"));
      }
    } catch (error: unknown) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setQuotaStatus((prev) => (prev === "ready" ? "ready" : "error"));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refreshQuota(controller.signal);

    const handleVisibilityChange = () => {
      if (
        document.visibilityState === "visible" &&
        pendingMobileSyncRef.current
      ) {
        pendingMobileSyncRef.current = false;
        void refreshQuota();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    if (!visitRecordedRef.current) {
      visitRecordedRef.current = true;
      void fetch("/api/analytics/visit", {
        method: "POST",
        credentials: "same-origin",
      }).catch(() => {});
    }

    fetch("/api/admin/summary", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return;
        const summaryPayload = (await res.json()) as AdminSummaryResponse;
        if (summaryPayload && typeof summaryPayload.authenticated === "boolean") {
          setAdminSummary(summaryPayload);
        }
      })
      .catch(() => {});

    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [refreshQuota]);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      setIsLoadingData(false);
      setLoadError(null);
      return;
    }

    const controller = new AbortController();
    setIsLoadingData(true);
    setLoadError(null);

    fetch("/data/kr_screener.json", {
      cache: reloadToken > 0 ? "reload" : "default",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const parsed = (await res.json()) as ScreenerData;
        if (!parsed || !Array.isArray(parsed.stocks)) {
          throw new Error("Invalid screener payload");
        }
        setData(parsed);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setLoadError(
          "스크리너 데이터를 불러오지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요."
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoadingData(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [initialData, reloadToken]);

  const allStocks = useMemo(() => data?.stocks ?? [], [data]);
  const totalCount = data?.totalCount ?? allStocks.length;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/data/kr_company_descriptions.json", {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: Partial<CompanyDescriptionsData> | null) => {
        if (payload?.descriptions && typeof payload.descriptions === "object") {
          setDescriptions(payload.descriptions);
        }
      })
      .catch(() => {
        // Silently ignore overview fetch failures; hover cards keep core metrics.
      });

    return () => {
      controller.abort();
    };
  }, []);

  const showToast = (type: "error" | "success", message: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ type, message });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 6000);
  };

  const isQuotaExhausted =
    downloadQuota !== null &&
    downloadQuota.limit > 0 &&
    downloadQuota.remaining === 0;

  const syncQuotaFromHeaders = (headers: Headers): DownloadQuotaState | null => {
    const rawLimit = headers.get("X-RateLimit-Limit");
    const rawRemaining = headers.get("X-RateLimit-Remaining");
    if (
      rawLimit === null ||
      rawLimit.trim() === "" ||
      rawRemaining === null ||
      rawRemaining.trim() === ""
    ) {
      return null;
    }
    const limitHeader = Number(rawLimit);
    const remainingHeader = Number(rawRemaining);
    if (
      !Number.isFinite(limitHeader) ||
      limitHeader <= 0 ||
      !Number.isFinite(remainingHeader)
    ) {
      return null;
    }
    const clampedRemaining = Math.max(0, Math.min(limitHeader, remainingHeader));
    const nextState: DownloadQuotaState = {
      limit: limitHeader,
      used: Math.max(0, limitHeader - clampedRemaining),
      remaining: clampedRemaining,
      resetAt: downloadQuota?.resetAt ?? "",
    };
    setDownloadQuota(nextState);
    setQuotaStatus("ready");
    return nextState;
  };

  const parseFilenameFromResponse = (
    res: Response,
    fallback: string
  ): string => {
    const xFileName = res.headers.get("X-File-Name");
    if (xFileName) {
      try {
        return decodeURIComponent(xFileName);
      } catch {
        // Fall through to Content-Disposition parsing.
      }
    }
    const disposition = res.headers.get("Content-Disposition") ?? "";
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1].trim());
      } catch {
        // Fall through to basic filename match.
      }
    }
    const basicMatch = disposition.match(/filename="([^"]+)"/i);
    return basicMatch?.[1]?.trim() || fallback;
  };

  const handleDownloadExcel = async (item: {
    ticker: string;
    corpCode: string;
    company: string;
  }) => {
    if (!/^\d{8}$/.test(item.corpCode)) {
      showToast(
        "error",
        `${item.company}(${item.ticker})의 DART 고유번호를 찾을 수 없습니다.`
      );
      return;
    }
    if (downloadingTickers.has(item.ticker)) {
      return;
    }
    if (isQuotaExhausted) {
      showToast(
        "error",
        "오늘 다운로드 한도(30회)를 모두 사용했습니다. 내일(KST 00:00) 초기화됩니다."
      );
      return;
    }

    const params = new URLSearchParams({
      corpCode: item.corpCode,
      ticker: item.ticker,
      company: item.company,
    });
    const downloadUrl = `/api/financials/excel?${params.toString()}`;
    const { isMobile, isInApp } = detectMobileDownloadEnv();

    if (isMobile) {
      setReportMenu((prev) => (prev?.ticker === item.ticker ? null : prev));
      pendingMobileSyncRef.current = true;
      showToast(
        "success",
        isInApp
          ? "엑셀 파일을 생성해 다운로드를 시작합니다. (약 3~8초 소요) 다운로드가 안 되면 '외부 브라우저로 열기'를 이용해 주세요."
          : "엑셀 파일을 생성해 다운로드를 시작합니다. (약 3~8초 소요)"
      );
      window.location.assign(downloadUrl);

      for (const timerId of quotaRefreshTimersRef.current) {
        clearTimeout(timerId);
      }
      quotaRefreshTimersRef.current = [
        setTimeout(() => void refreshQuota(), 5000),
        setTimeout(() => {
          pendingMobileSyncRef.current = false;
          void refreshQuota();
        }, 10000),
      ];
      return;
    }

    setDownloadingTickers((prev) => {
      const next = new Set(prev);
      next.add(item.ticker);
      return next;
    });

    try {
      const res = await fetch(downloadUrl, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });

      const headerQuota = syncQuotaFromHeaders(res.headers);

      if (res.status === 429) {
        let errorMsg =
          "오늘 다운로드 한도(30회)를 모두 사용했습니다. 내일(KST 00:00) 초기화됩니다.";
        try {
          const payload = (await res.json()) as {
            error?: string;
            limit?: number;
            resetAt?: string;
          };
          if (payload?.error) errorMsg = payload.error;
          const resolvedLimit =
            typeof payload?.limit === "number" && payload.limit > 0
              ? payload.limit
              : downloadQuota && downloadQuota.limit > 0
              ? downloadQuota.limit
              : 30;
          setDownloadQuota((prev) => ({
            limit: resolvedLimit,
            used: resolvedLimit,
            remaining: 0,
            resetAt: payload?.resetAt ?? prev?.resetAt ?? "",
          }));
          setQuotaStatus("ready");
        } catch {
          const fallbackLimit =
            downloadQuota && downloadQuota.limit > 0 ? downloadQuota.limit : 30;
          setDownloadQuota((prev) => ({
            limit: fallbackLimit,
            used: fallbackLimit,
            remaining: 0,
            resetAt: prev?.resetAt ?? "",
          }));
          setQuotaStatus("ready");
        }
        showToast("error", errorMsg);
        return;
      }

      if (!res.ok) {
        let errorMsg = "엑셀 파일 생성 중 오류가 발생했습니다.";
        try {
          const payload = (await res.json()) as { error?: string };
          if (payload?.error) errorMsg = payload.error;
        } catch {
          // Keep default error message.
        }
        showToast("error", errorMsg);
        return;
      }

      const blob = await res.blob();
      const safeCompany = item.company.replace(/[\\/:*?"<>|]/g, "").trim();
      const fallbackName = `${safeCompany}_${item.ticker}_10개년_재무제표.xlsx`;
      const filename = parseFilenameFromResponse(res, fallbackName);

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);

      setReportMenu((prev) => (prev?.ticker === item.ticker ? null : prev));

      const effectiveQuota = headerQuota ?? downloadQuota;
      const quotaNote = effectiveQuota
        ? ` (오늘 남은 횟수 ${effectiveQuota.remaining}/${effectiveQuota.limit}회)`
        : "";
      showToast(
        "success",
        `${item.company} 10개년 재무제표 엑셀 다운로드를 완료했습니다.${quotaNote}`
      );
    } catch {
      showToast(
        "error",
        "네트워크 오류로 엑셀 파일을 다운로드하지 못했습니다."
      );
    } finally {
      setDownloadingTickers((prev) => {
        const next = new Set(prev);
        next.delete(item.ticker);
        return next;
      });
    }
  };

  const categoryOptionsByCol = useMemo<
    Record<CategoryFilterKey, CategoryOption[]>
  >(() => {
    const buildOptions = (colKey: CategoryFilterKey): CategoryOption[] => {
      const counts = new Map<string, number>();
      for (const stock of allStocks) {
        const val = getCategoryDisplayValue(stock, colKey);
        counts.set(val, (counts.get(val) ?? 0) + 1);
      }
      return Array.from(counts.entries())
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => {
          if (a.value === UNCLASSIFIED_LABEL && b.value !== UNCLASSIFIED_LABEL)
            return 1;
          if (b.value === UNCLASSIFIED_LABEL && a.value !== UNCLASSIFIED_LABEL)
            return -1;
          if (b.count !== a.count) return b.count - a.count;
          return a.value.localeCompare(b.value, "ko");
        });
    };

    return {
      market: buildOptions("market"),
      sector: buildOptions("sector"),
      industry: buildOptions("industry"),
    };
  }, [allStocks]);

  const categoryFilterSets = useMemo(() => {
    const sets: Partial<Record<CategoryFilterKey, Set<string>>> = {};
    (["market", "sector", "industry"] as CategoryFilterKey[]).forEach(
      (colKey) => {
        const selected = categoryFilters[colKey];
        if (selected !== undefined) {
          sets[colKey] = new Set(selected);
        }
      }
    );
    return sets;
  }, [categoryFilters]);

  const noteCounts = useMemo(() => {
    let watch = 0;
    let hold = 0;
    let pass = 0;
    let hasMemo = 0;
    for (const stock of allStocks) {
      const n = notes[normalizeTickerKey(stock.ticker)];
      if (!n) continue;
      if (n.status === "watch") watch += 1;
      else if (n.status === "hold") hold += 1;
      else if (n.status === "pass") pass += 1;
      if (n.memo.trim() !== "") hasMemo += 1;
    }
    return { watch, hold, pass, hasMemo };
  }, [allStocks, notes]);

  const filteredStocks = useMemo(() => {
    const raw = searchQuery.trim().toLowerCase();
    const activeCatEntries = (
      Object.entries(categoryFilterSets) as [CategoryFilterKey, Set<string>][]
    ).filter(([, set]) => Boolean(set));
    const activeNumEntries = (
      Object.entries(numericFilters) as [NumericFilterKey, NumericRangeFilter][]
    ).filter(([, filter]) => Boolean(filter));

    if (
      !raw &&
      activeCatEntries.length === 0 &&
      activeNumEntries.length === 0 &&
      noteFilter === "all" &&
      !hidePassed
    ) {
      return allStocks;
    }

    return allStocks.filter((stock) => {
      if (raw) {
        const ticker = stock.ticker.toLowerCase();
        const company = stock.company.toLowerCase();
        if (!ticker.includes(raw) && !company.includes(raw)) {
          return false;
        }
      }

      if (hidePassed || noteFilter !== "all") {
        const stockNote = notes[normalizeTickerKey(stock.ticker)];
        if (hidePassed && stockNote?.status === "pass") return false;
        if (noteFilter === "watch" && stockNote?.status !== "watch") {
          return false;
        }
        if (noteFilter === "hold" && stockNote?.status !== "hold") {
          return false;
        }
        if (
          noteFilter === "hasMemo" &&
          !(stockNote && stockNote.memo.trim() !== "")
        ) {
          return false;
        }
      }

      for (const [colKey, allowedSet] of activeCatEntries) {
        const val = getCategoryDisplayValue(stock, colKey);
        if (!allowedSet.has(val)) return false;
      }

      for (const [colKey, numFilter] of activeNumEntries) {
        const numVal = getNumericFilterValue(stock, colKey);
        if (!matchesNumericFilter(numVal, numFilter)) return false;
      }

      return true;
    });
  }, [
    allStocks,
    searchQuery,
    categoryFilterSets,
    numericFilters,
    notes,
    noteFilter,
    hidePassed,
  ]);

  const sortedStocks = useMemo(() => {
    const list = [...filteredStocks];
    list.sort((a, b) => {
      const aVal = getSortableValue(a, sortConfig.key);
      const bVal = getSortableValue(b, sortConfig.key);
      if (aVal === null && bVal === null) return a.rank - b.rank;
      if (aVal === null) return 1;
      if (bVal === null) return -1;
      if (aVal !== bVal) {
        return sortConfig.dir === "asc" ? aVal - bVal : bVal - aVal;
      }
      return a.rank - b.rank;
    });
    return list;
  }, [filteredStocks, sortConfig]);

  const totalPages = Math.max(1, Math.ceil(sortedStocks.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const pageStocks = sortedStocks.slice(startIndex, startIndex + PAGE_SIZE);
  const pageNumbers = getPageNumbers(safePage, totalPages);

  const persistColWidths = (nextWidths: Record<ColumnKey, number>) => {
    const isDefault = COLUMN_ORDER.every(
      (key) => nextWidths[key] === DEFAULT_COL_WIDTHS[key]
    );
    try {
      if (isDefault) {
        window.localStorage.removeItem(COL_WIDTHS_STORAGE_KEY);
      } else {
        window.localStorage.setItem(
          COL_WIDTHS_STORAGE_KEY,
          JSON.stringify(nextWidths)
        );
      }
    } catch {
      // Ignore storage write failures.
    }
  };

  const handleResizeStart = (
    colKey: ColumnKey,
    e: React.MouseEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();

    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = colWidthsRef.current[colKey];
    let latestWidths = { ...colWidthsRef.current };

    setResizingCol(colKey);
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const nextWidth = clampColWidth(colKey, startWidth + deltaX);
      if (nextWidth === latestWidths[colKey]) return;
      latestWidths = { ...latestWidths, [colKey]: nextWidth };
      colWidthsRef.current = latestWidths;
      setColWidths(latestWidths);
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      window.removeEventListener("blur", handleMouseUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      dragCleanupRef.current = null;
    };

    const handleMouseUp = () => {
      suppressSortUntilRef.current = Date.now() + 250;
      cleanup();
      setResizingCol(null);
      persistColWidths(colWidthsRef.current);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    window.addEventListener("blur", handleMouseUp);
  };

  const handleResetSingleColumn = (colKey: ColumnKey) => {
    const nextWidths = {
      ...colWidthsRef.current,
      [colKey]: DEFAULT_COL_WIDTHS[colKey],
    };
    colWidthsRef.current = nextWidths;
    setColWidths(nextWidths);
    persistColWidths(nextWidths);
  };

  const handleResetAllColumns = () => {
    const nextWidths = { ...DEFAULT_COL_WIDTHS };
    colWidthsRef.current = nextWidths;
    setColWidths(nextWidths);
    persistColWidths(nextWidths);
  };

  useEffect(() => {
    if (!openFilter) return;
    const handleClose = () => setOpenFilter(null);
    const tableEl = tableContainerRef.current;
    tableEl?.addEventListener("scroll", handleClose);
    window.addEventListener("resize", handleClose);
    return () => {
      tableEl?.removeEventListener("scroll", handleClose);
      window.removeEventListener("resize", handleClose);
    };
  }, [openFilter]);

  useEffect(() => {
    if (!openNote && !hoveredNotePreview) return;
    const handleClose = () => {
      setOpenNote(null);
      setHoveredNotePreview(null);
    };
    const tableEl = tableContainerRef.current;
    tableEl?.addEventListener("scroll", handleClose);
    window.addEventListener("resize", handleClose);
    return () => {
      tableEl?.removeEventListener("scroll", handleClose);
      window.removeEventListener("resize", handleClose);
    };
  }, [openNote, hoveredNotePreview]);

  useEffect(() => {
    if (!isBackupMenuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (backupMenuRef.current?.contains(target)) return;
      setIsBackupMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsBackupMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isBackupMenuOpen]);

  useEffect(() => {
    if (!reportMenu) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (reportMenuRef.current?.contains(target)) return;
      if (target?.closest?.('[data-report-menu-trigger="true"]')) return;
      setReportMenu(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setReportMenu(null);
      }
    };

    const handleCloseOnMove = () => setReportMenu(null);
    const tableEl = tableContainerRef.current;

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleCloseOnMove);
    tableEl?.addEventListener("scroll", handleCloseOnMove);

    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleCloseOnMove);
      tableEl?.removeEventListener("scroll", handleCloseOnMove);
    };
  }, [reportMenu]);

  const handleSaveNote = (
    ticker: string,
    status: NoteStatus | null,
    memo: string
  ) => {
    setNotes((prev) => {
      const next = upsertTickerNote(prev, ticker, status, memo);
      saveNotesToStorage(next);
      return next;
    });
    setOpenNote(null);
    setHoveredNotePreview(null);
  };

  const handleDeleteNote = (ticker: string) => {
    setNotes((prev) => {
      const next = deleteTickerNote(prev, ticker);
      saveNotesToStorage(next);
      return next;
    });
    setOpenNote(null);
    setHoveredNotePreview(null);
  };

  const handleOpenNotePopover = (
    stock: StockItem,
    e: React.MouseEvent<HTMLButtonElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();

    const key = normalizeTickerKey(stock.ticker);
    if (openNote && normalizeTickerKey(openNote.ticker) === key) {
      setOpenNote(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const popWidth = 336;
    const popHeight = 334;
    const margin = 12;
    const gap = 6;

    const preferredLeft =
      rect.right + gap + popWidth <= window.innerWidth - margin
        ? rect.right + gap
        : rect.left + popWidth <= window.innerWidth - margin
        ? rect.left
        : rect.right - popWidth;
    const left = Math.max(
      margin,
      Math.min(preferredLeft, window.innerWidth - popWidth - margin)
    );
    const openBelow =
      rect.bottom + gap + popHeight <= window.innerHeight - margin;
    const top = openBelow
      ? rect.bottom + gap
      : Math.max(margin, rect.top - popHeight - gap);

    setActiveHoverKey(null);
    setHoveredNotePreview(null);
    setOpenFilter(null);
    setReportMenu(null);
    setIsBackupMenuOpen(false);
    setOpenNote({ ticker: key, company: stock.company, top, left });
  };

  const handleShowNotePreview = (ticker: string, el: HTMLElement) => {
    const key = normalizeTickerKey(ticker);
    if (openNote && normalizeTickerKey(openNote.ticker) === key) return;
    if (!notes[key]) return;

    const rect = el.getBoundingClientRect();
    const tipWidth = 264;
    const tipHeight = 116;
    const margin = 12;
    const gap = 8;

    const preferredLeft =
      rect.right + gap + tipWidth <= window.innerWidth - margin
        ? rect.right + gap
        : rect.left - tipWidth - gap;
    const left = Math.max(
      margin,
      Math.min(preferredLeft, window.innerWidth - tipWidth - margin)
    );
    const openBelow = rect.top + tipHeight <= window.innerHeight - margin;
    const top = openBelow
      ? Math.max(margin, rect.top - 4)
      : Math.max(margin, rect.bottom - tipHeight);

    setHoveredNotePreview({ ticker: key, top, left });
  };

  const handleExportNotes = () => {
    const totalCount = Object.keys(notes).length;
    const filename = downloadNotesBackup(notes);
    setIsBackupMenuOpen(false);
    showToast(
      "success",
      totalCount > 0
        ? `메모 ${totalCount.toLocaleString()}건을 ${filename} 파일로 내보냈습니다.`
        : `빈 메모 백업 파일(${filename})을 다운로드했습니다.`
    );
  };

  const handleImportNotesFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    setIsBackupMenuOpen(false);
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = parseNotesBackupJson(text);
      if (!parsed.ok) {
        showToast("error", parsed.error);
        return;
      }
      const merged = mergeNotes(notes, parsed.notes);
      setNotes(merged.notes);
      saveNotesToStorage(merged.notes);

      if (merged.totalValidInFile === 0) {
        showToast("success", "가져올 유효한 메모 항목이 없습니다.");
        return;
      }
      showToast(
        "success",
        `메모 가져오기 완료: 신규 ${merged.importedCount.toLocaleString()}건, 최신 갱신 ${merged.updatedCount.toLocaleString()}건 (기존 최신 유지 ${merged.skippedCount.toLocaleString()}건)`
      );
    } catch {
      showToast("error", "메모 백업 파일을 읽는 중 오류가 발생했습니다.");
    }
  };

  const handleOpenFilter = (
    colKey: FilterableColumnKey,
    e: React.MouseEvent<HTMLButtonElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();

    if (openFilter?.colKey === colKey) {
      setOpenFilter(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const isCat = isCategoryFilterKey(colKey);
    const popWidth = isCat ? 280 : 276;
    const popHeight = isCat ? 388 : 272;
    const margin = 12;
    const gap = 6;

    const preferredLeft =
      rect.left + popWidth <= window.innerWidth - margin
        ? rect.left
        : rect.right - popWidth;
    const left = Math.max(
      margin,
      Math.min(preferredLeft, window.innerWidth - popWidth - margin)
    );
    const openBelow =
      rect.bottom + gap + popHeight <= window.innerHeight - margin;
    const top = openBelow
      ? rect.bottom + gap
      : Math.max(margin, rect.top - popHeight - gap);

    setActiveHoverKey(null);
    setHoveredNotePreview(null);
    setOpenNote(null);
    setReportMenu(null);
    setIsBackupMenuOpen(false);
    setOpenFilter({ colKey, top, left });
  };

  const handleOpenReportMenu = (
    stock: StockItem,
    e: React.MouseEvent<HTMLButtonElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();

    if (reportMenu?.ticker === stock.ticker) {
      setReportMenu(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 276;
    const menuHeight = 276;
    const gap = 6;
    const margin = 12;

    const left = Math.max(
      margin,
      Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - margin)
    );
    const openBelow =
      rect.bottom + gap + menuHeight <= window.innerHeight - margin;
    const top = openBelow
      ? rect.bottom + gap
      : Math.max(margin, rect.top - menuHeight - gap);

    setActiveHoverKey(null);
    setHoveredNotePreview(null);
    setOpenNote(null);
    setOpenFilter(null);
    setIsBackupMenuOpen(false);
    setReportMenu({
      ticker: stock.ticker,
      corpCode: stock.corpCode,
      company: stock.company,
      top,
      left,
    });
  };

  const resetPaginationAfterFilter = () => {
    setCurrentPage(1);
    setPageInput("1");
    setActiveHoverKey(null);
    setHoveredNotePreview(null);
    setOpenNote(null);
    setReportMenu(null);
    setIsBackupMenuOpen(false);
    tableContainerRef.current?.scrollTo({ top: 0 });
  };

  const handleNoteFilterChange = (nextFilter: NoteFilterMode) => {
    setNoteFilter(nextFilter);
    resetPaginationAfterFilter();
  };

  const handleToggleHidePassed = () => {
    setHidePassed((prev) => !prev);
    resetPaginationAfterFilter();
  };

  const handleResetNoteFilters = () => {
    setNoteFilter("all");
    setHidePassed(false);
    resetPaginationAfterFilter();
  };

  const handleCategoryFilterChange = (
    colKey: CategoryFilterKey,
    next: string[] | undefined
  ) => {
    setCategoryFilters((prev) => {
      const updated = { ...prev };
      if (next === undefined) {
        delete updated[colKey];
      } else {
        updated[colKey] = next;
      }
      return updated;
    });
    resetPaginationAfterFilter();
  };

  const handleNumericFilterChange = (
    colKey: NumericFilterKey,
    next: NumericRangeFilter | undefined
  ) => {
    setNumericFilters((prev) => {
      const updated = { ...prev };
      if (next === undefined) {
        delete updated[colKey];
      } else {
        updated[colKey] = next;
      }
      return updated;
    });
    resetPaginationAfterFilter();
  };

  const handleResetAllFilters = () => {
    setCategoryFilters({});
    setNumericFilters({});
    setOpenFilter(null);
    resetPaginationAfterFilter();
  };

  const handleSortClick = (key: SortKey) => {
    if (resizingCol !== null || Date.now() < suppressSortUntilRef.current) {
      return;
    }
    setSortConfig((prev) => {
      if (key === "marketCap") {
        if (prev.key !== "marketCap") return { key: "marketCap", dir: "desc" };
        return {
          key: "marketCap",
          dir: prev.dir === "desc" ? "asc" : "desc",
        };
      }
      if (prev.key !== key) {
        return { key, dir: key === "per" ? "asc" : "desc" };
      }
      if (key === "per") {
        return prev.dir === "asc" ? { key, dir: "desc" } : DEFAULT_SORT;
      }
      return prev.dir === "desc" ? { key, dir: "asc" } : DEFAULT_SORT;
    });
    setCurrentPage(1);
    setPageInput("1");
    setActiveHoverKey(null);
    setHoveredNotePreview(null);
    setOpenNote(null);
    setReportMenu(null);
    setIsBackupMenuOpen(false);
    tableContainerRef.current?.scrollTo({ top: 0 });
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    setCurrentPage(1);
    setPageInput("1");
    setActiveHoverKey(null);
    setHoveredNotePreview(null);
    setOpenNote(null);
    setReportMenu(null);
    setIsBackupMenuOpen(false);
  };

  const handlePageChange = (page: number) => {
    const clamped = Math.max(1, Math.min(totalPages, page));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
    setActiveHoverKey(null);
    setHoveredNotePreview(null);
    setOpenNote(null);
    setReportMenu(null);
    setIsBackupMenuOpen(false);
    tableContainerRef.current?.scrollTo({ top: 0 });
  };

  const handlePageJumpSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (Number.isNaN(parsed)) {
      setPageInput(String(safePage));
      return;
    }
    handlePageChange(parsed);
  };

  const handleHoverOpenChange = (hoverKey: string, open: boolean) => {
    if (open) {
      setActiveHoverKey(hoverKey);
    } else {
      setActiveHoverKey((prev) => (prev === hoverKey ? null : prev));
    }
  };

  const hasSearchQuery = searchQuery.trim().length > 0;
  const showingFrom = sortedStocks.length === 0 ? 0 : startIndex + 1;
  const showingTo = startIndex + pageStocks.length;
  const totalTableWidth = useMemo(
    () => COLUMN_ORDER.reduce((sum, key) => sum + colWidths[key], 0),
    [colWidths]
  );
  const hasCustomColWidths = useMemo(
    () =>
      COLUMN_ORDER.some(
        (key) => colWidths[key] !== DEFAULT_COL_WIDTHS[key]
      ),
    [colWidths]
  );

  const activeFilterChips = useMemo(() => {
    const chips: { key: FilterableColumnKey; label: string }[] = [];
    const catKeys: CategoryFilterKey[] = ["market", "sector", "industry"];
    for (const k of catKeys) {
      const selected = categoryFilters[k];
      if (selected === undefined) continue;
      const colName = COLUMN_CONFIG[k].label;
      let summary = "";
      if (selected.length === 0) {
        summary = "선택 없음";
      } else if (selected.length === 1) {
        summary = selected[0];
      } else {
        summary = `${selected[0]} 외 ${selected.length - 1}`;
      }
      chips.push({ key: k, label: `${colName}: ${summary}` });
    }
    const numKeys: NumericFilterKey[] = [
      "marketCap",
      "per",
      "dividendYield",
      "revenue",
      "netIncome",
      "totalAssets",
      "totalLiabilities",
    ];
    for (const k of numKeys) {
      const f = numericFilters[k];
      if (!f) continue;
      chips.push({ key: k, label: formatNumericChipLabel(k, f) });
    }
    return chips;
  }, [categoryFilters, numericFilters]);

  const hasActiveColumnFilters = activeFilterChips.length > 0;
  const hasActiveNoteFilter = noteFilter !== "all" || hidePassed;
  const isFiltered =
    hasSearchQuery || hasActiveColumnFilters || hasActiveNoteFilter;

  const isColumnFilterActive = (colKey: FilterableColumnKey): boolean => {
    if (isCategoryFilterKey(colKey)) {
      return categoryFilters[colKey] !== undefined;
    }
    return numericFilters[colKey] !== undefined;
  };

  const renderFilterButton = (colKey: FilterableColumnKey) => {
    const active = isColumnFilterActive(colKey);
    const isOpen = openFilter?.colKey === colKey;
    const label = COLUMN_CONFIG[colKey].label;
    return (
      <button
        type="button"
        data-filter-trigger={colKey}
        aria-label={`${label} 필터`}
        aria-expanded={isOpen}
        title={`${label} 필터`}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => handleOpenFilter(colKey, e)}
        className={`inline-flex shrink-0 items-center justify-center rounded p-0.5 transition-colors focus:outline-none ${
          active || isOpen
            ? "bg-[#e8f1fb] text-[#1d68b8]"
            : "text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        }`}
      >
        <Filter className={`h-3 w-3 ${active ? "fill-[#1d68b8]/20" : ""}`} />
      </button>
    );
  };

  const renderResizeHandle = (colKey: ColumnKey, isLastColumn = false) => {
    const isDraggingThis = resizingCol === colKey;
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`${COLUMN_CONFIG[colKey].label} 열 너비 조절`}
        data-resize-handle={colKey}
        title="드래그해 열 너비 조절 · 더블클릭 시 기본값 복구"
        onMouseDown={(e) => handleResizeStart(colKey, e)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDoubleClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          handleResetSingleColumn(colKey);
        }}
        className={`group/resizer absolute top-0 right-0 z-10 flex h-full w-2 cursor-col-resize select-none items-stretch justify-center ${
          isLastColumn ? "" : "translate-x-1/2"
        }`}
      >
        <span
          aria-hidden="true"
          className={`my-1.5 w-[2px] rounded-full transition-colors ${
            isDraggingThis
              ? "bg-[#1d68b8]"
              : "bg-transparent group-hover/resizer:bg-[#1d68b8]"
          }`}
        />
      </div>
    );
  };

  const renderSortableHeader = (
    key: SortKey,
    colKey: ColumnKey,
    label: string,
    thClassName: string,
    tooltipText?: string
  ) => {
    const isActive = sortConfig.key === key;
    const ariaSort = isActive
      ? sortConfig.dir === "asc"
        ? "ascending"
        : "descending"
      : "none";

    return (
      <th className={`relative ${thClassName}`} aria-sort={ariaSort}>
        <div className="flex items-center justify-end gap-0.5 pr-1">
          <div className="group relative inline-flex items-center justify-end">
            <button
              type="button"
              onClick={() => handleSortClick(key)}
              title={tooltipText}
              className={`inline-flex items-center gap-0.5 rounded px-0.5 py-0.5 transition-colors focus:outline-none ${
                isActive
                  ? "font-bold text-[#1d68b8]"
                  : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              }`}
            >
              <span>{label}</span>
              <span
                aria-hidden="true"
                className={`text-[10px] leading-none ${
                  isActive
                    ? "text-[#1d68b8]"
                    : "text-slate-400 opacity-0 transition-opacity group-hover:opacity-100"
                }`}
              >
                {isActive ? (sortConfig.dir === "asc" ? "▲" : "▼") : "⇅"}
              </span>
            </button>
            {tooltipText && (
              <div
                role="tooltip"
                className="pointer-events-none absolute right-0 top-full z-30 mt-1.5 hidden w-max max-w-[235px] whitespace-normal rounded-md border border-slate-200 bg-slate-900 px-2.5 py-1.5 text-left text-[11px] font-normal leading-snug text-white shadow-lg group-hover:block"
              >
                {tooltipText}
              </div>
            )}
          </div>
          {renderFilterButton(colKey as FilterableColumnKey)}
        </div>
        {renderResizeHandle(colKey)}
      </th>
    );
  };

  const referenceDateStr = data?.tradeDate || data?.updatedAt || "";

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 shrink-0 text-[#1d68b8]" />
              <h1 className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
                국내 상장기업 스크리너
              </h1>
            </div>
            <div className="flex items-center gap-2.5 text-xs text-slate-500 whitespace-nowrap">
              {isLoadingData && !data ? (
                <span className="inline-flex items-center gap-1.5 text-slate-400">
                  <Loader2 className="h-3 w-3 animate-spin text-[#1d68b8]" />
                  <span>데이터 불러오는 중...</span>
                </span>
              ) : loadError && !data ? (
                <span className="font-medium text-red-600">
                  데이터 로드 실패
                </span>
              ) : (
                <>
                  <span>기준일 {formatUpdatedAt(referenceDateStr)}</span>
                  <span className="text-slate-300">|</span>
                  <span className="tabular-nums">
                    {isFiltered && (
                      <strong className="sr-only">필터 활성화됨</strong>
                    )}
                    {isFiltered ? (
                      <>
                        총 {totalCount.toLocaleString()}개 중{" "}
                        <strong className="font-semibold text-[#1d68b8]">
                          {filteredStocks.length.toLocaleString()}
                        </strong>
                        개 표시
                      </>
                    ) : (
                      <>
                        총{" "}
                        <strong className="font-semibold text-[#1d68b8]">
                          {totalCount.toLocaleString()}
                        </strong>
                        개 기업
                      </>
                    )}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:justify-end">
            <a
              href="https://blog.naver.com/jiniand1004"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
            >
              <FileText className="h-3.5 w-3.5 text-[#1d68b8]" />
              <span>10개년 재무제표 분석 블로그</span>
              <ExternalLink className="h-3 w-3 opacity-60" />
            </a>

            <a
              href="https://www.yes24.com/product/goods/124838987"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[#1d68b8]" />
              <span>재무제표 분석방법 도서 구매</span>
              <ExternalLink className="h-3 w-3 opacity-60" />
            </a>

            <span
              aria-hidden="true"
              className="mx-0.5 hidden h-4 w-px bg-slate-200 xl:block"
            />

            <div className="relative min-w-[200px] flex-1 sm:w-64 sm:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="종목코드 또는 기업명 검색..."
                aria-label="종목코드 또는 기업명 검색"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-9 pr-8 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
              />
              {hasSearchQuery && (
                <button
                  type="button"
                  onClick={() => handleSearchChange("")}
                  aria-label="검색어 지우기"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-4 sm:px-6">
        <div
          aria-label="개인 메모 필터 및 백업 도구"
          className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/60 px-3 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 whitespace-nowrap">
              <StickyNote className="h-3.5 w-3.5 text-[#1d68b8]" />
              <span>내 메모</span>
            </span>

            <button
              type="button"
              aria-pressed={noteFilter === "all"}
              onClick={() => handleNoteFilterChange("all")}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                noteFilter === "all"
                  ? "border-[#1d68b8] bg-[#e8f1fb] font-semibold text-[#1d68b8]"
                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50"
              }`}
            >
              <span>전체</span>
            </button>

            <button
              type="button"
              aria-pressed={noteFilter === "watch"}
              onClick={() => handleNoteFilterChange("watch")}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                noteFilter === "watch"
                  ? "border-emerald-500 bg-emerald-50 font-semibold text-emerald-700"
                  : "border-slate-200 bg-white text-slate-600 hover:border-emerald-300 hover:bg-emerald-50/50 hover:text-emerald-700"
              }`}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-emerald-500"
              />
              <span>관심</span>
              <span className="tabular-nums opacity-80">
                ({noteCounts.watch})
              </span>
            </button>

            <button
              type="button"
              aria-pressed={noteFilter === "hold"}
              onClick={() => handleNoteFilterChange("hold")}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                noteFilter === "hold"
                  ? "border-amber-500 bg-amber-50 font-semibold text-amber-700"
                  : "border-slate-200 bg-white text-slate-600 hover:border-amber-300 hover:bg-amber-50/50 hover:text-amber-700"
              }`}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-amber-500"
              />
              <span>보류</span>
              <span className="tabular-nums opacity-80">
                ({noteCounts.hold})
              </span>
            </button>

            <button
              type="button"
              aria-pressed={noteFilter === "hasMemo"}
              onClick={() => handleNoteFilterChange("hasMemo")}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                noteFilter === "hasMemo"
                  ? "border-[#1d68b8] bg-[#e8f1fb] font-semibold text-[#1d68b8]"
                  : "border-slate-200 bg-white text-slate-600 hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
              }`}
            >
              <span>메모 있음</span>
              <span className="tabular-nums opacity-80">
                ({noteCounts.hasMemo})
              </span>
            </button>

            <span
              aria-hidden="true"
              className="mx-0.5 hidden h-3.5 w-px bg-slate-200 sm:inline-block"
            />

            <button
              type="button"
              aria-pressed={hidePassed}
              onClick={handleToggleHidePassed}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                hidePassed
                  ? "border-slate-600 bg-slate-700 font-semibold text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-100"
              }`}
            >
              <EyeOff className="h-3 w-3" />
              <span>패스 숨기기</span>
              <span className="tabular-nums opacity-80">
                ({noteCounts.pass})
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {adminSummary?.authenticated === true && (
              <Link
                href="/admin"
                data-testid="admin-secret-badge"
                title="운영 통계 대시보드(/admin)로 이동"
                className="inline-flex items-center gap-1.5 rounded-md border border-[#1d68b8]/25 bg-[#f1f6fc] px-2.5 py-1 text-[11px] font-medium text-[#1d68b8] tabular-nums whitespace-nowrap transition-colors hover:border-[#1d68b8]/50 hover:bg-[#e8f1fb]"
              >
                <BarChart3 className="h-3.5 w-3.5 shrink-0" />
                {adminSummary.configured ? (
                  <span>
                    오늘 UV{" "}
                    <strong>
                      {(adminSummary.today?.uniqueVisitors ?? 0).toLocaleString()}
                    </strong>{" "}
                    · DL{" "}
                    <strong>
                      {(adminSummary.today?.downloads ?? 0).toLocaleString()}
                    </strong>{" "}
                    | 누적{" "}
                    <strong>
                      {(
                        adminSummary.totals?.uniqueVisitors ?? 0
                      ).toLocaleString()}
                    </strong>{" "}
                    ·{" "}
                    <strong>
                      {(adminSummary.totals?.downloads ?? 0).toLocaleString()}
                    </strong>
                  </span>
                ) : (
                  <span>운영 통계 (DB 설정 필요)</span>
                )}
              </Link>
            )}

            {downloadQuota !== null ? (
              <span
                data-testid="excel-quota-badge"
                title="10개년 재무제표 엑셀 일일 다운로드 잔여 횟수 (매일 00:00 KST 초기화)"
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium tabular-nums whitespace-nowrap ${
                  isQuotaExhausted
                    ? "border-red-200 bg-red-50 text-red-700"
                    : downloadQuota.remaining <= 5
                    ? "border-amber-200 bg-amber-50 text-amber-700"
                    : "border-slate-200 bg-white text-slate-600"
                }`}
              >
                <FileSpreadsheet
                  className={`h-3.5 w-3.5 ${
                    isQuotaExhausted
                      ? "text-red-600"
                      : downloadQuota.remaining <= 5
                      ? "text-amber-600"
                      : "text-[#16a34a]"
                  }`}
                />
                {isQuotaExhausted ? (
                  <span>
                    오늘 다운로드 한도 소진 (0/{downloadQuota.limit}회)
                  </span>
                ) : (
                  <span>
                    오늘 남은 다운로드{" "}
                    <strong className="font-semibold text-slate-800">
                      {downloadQuota.remaining}/{downloadQuota.limit}
                    </strong>
                    회
                  </span>
                )}
              </span>
            ) : quotaStatus === "error" ? (
              <button
                type="button"
                data-testid="excel-quota-badge"
                onClick={() => void refreshQuota()}
                title="다운로드 한도 정보를 다시 불러옵니다."
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 whitespace-nowrap transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
              >
                <RotateCcw className="h-3 w-3 text-[#1d68b8]" />
                <span>한도 재확인</span>
              </button>
            ) : (
              <span
                data-testid="excel-quota-badge"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-400 whitespace-nowrap"
              >
                <Loader2 className="h-3 w-3 animate-spin text-slate-400" />
                <span>한도 확인 중...</span>
              </span>
            )}

            {hasCustomColWidths && (
              <button
                type="button"
                onClick={handleResetAllColumns}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 shadow-xs transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>열 너비 초기화</span>
              </button>
            )}

            <div ref={backupMenuRef} className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={isBackupMenuOpen}
                onClick={() => {
                  setOpenFilter(null);
                  setReportMenu(null);
                  setOpenNote(null);
                  setHoveredNotePreview(null);
                  setIsBackupMenuOpen((prev) => !prev);
                }}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shadow-xs transition-colors ${
                  isBackupMenuOpen
                    ? "border-[#1d68b8] bg-[#e8f1fb] text-[#1d68b8]"
                    : "border-slate-200 bg-white text-slate-700 hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
                }`}
              >
                <FileJson className="h-3.5 w-3.5 text-[#1d68b8]" />
                <span>메모 백업</span>
                <ChevronDown className="h-3 w-3 opacity-70" />
              </button>

              {isBackupMenuOpen && (
                <div
                  role="menu"
                  aria-label="메모 JSON 백업 및 불러오기"
                  className="absolute right-0 top-full z-40 mt-1.5 w-[264px] overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-xs shadow-xl"
                >
                  <div className="border-b border-slate-100 bg-slate-50/70 px-3 py-2 text-[11px] leading-snug text-slate-500">
                    집 PC &harr; 사무실 PC 이동 시 JSON 파일로 메모를 옮길 수
                    있습니다.
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleExportNotes}
                    className="flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[#f1f6fc]"
                  >
                    <Download className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1d68b8]" />
                    <div>
                      <div className="font-semibold text-slate-800">
                        JSON 내보내기
                      </div>
                      <div className="text-[11px] text-slate-500">
                        현재 메모 {Object.keys(notes).length.toLocaleString()}건
                        파일 저장
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => backupFileInputRef.current?.click()}
                    className="flex w-full items-start gap-2.5 border-t border-slate-100 px-3 py-2 text-left transition-colors hover:bg-[#f1f6fc]"
                  >
                    <Upload className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <div>
                      <div className="font-semibold text-slate-800">
                        JSON 불러오기
                      </div>
                      <div className="text-[11px] text-slate-500">
                        기존 메모와 병합 (최신 수정 우선)
                      </div>
                    </div>
                  </button>
                </div>
              )}

              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportNotesFile}
                className="hidden"
              />
            </div>
          </div>
        </div>

        {hasActiveColumnFilters && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-medium text-slate-600 tabular-nums">
              필터 결과{" "}
              <strong className="font-semibold text-[#1d68b8]">
                {sortedStocks.length.toLocaleString()}
              </strong>
              개 / 총 {totalCount.toLocaleString()}개
            </span>
            {activeFilterChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => {
                  if (isCategoryFilterKey(chip.key)) {
                    handleCategoryFilterChange(chip.key, undefined);
                  } else {
                    handleNumericFilterChange(chip.key, undefined);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-full border border-[#1d68b8]/30 bg-[#f1f6fc] px-2.5 py-0.5 text-[11px] font-medium text-[#1d68b8] transition-colors hover:border-[#1d68b8]/60 hover:bg-[#e8f1fb]"
              >
                <span>{chip.label}</span>
                <X className="h-3 w-3" />
              </button>
            ))}
            <button
              type="button"
              onClick={handleResetAllFilters}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700"
            >
              <RotateCcw className="h-3 w-3" />
              <span>전체 필터 초기화</span>
            </button>
          </div>
        )}

        <div
          ref={tableContainerRef}
          className={`${
            hasActiveColumnFilters
              ? "max-h-[calc(100vh-226px)]"
              : "max-h-[calc(100vh-192px)]"
          } overflow-auto rounded-lg border border-slate-200 bg-white`}
        >
          <table
            style={{ width: `${totalTableWidth}px` }}
            className="table-fixed border-collapse text-left text-[12.5px]"
          >
            <colgroup>
              {COLUMN_ORDER.map((colKey) => (
                <col key={colKey} style={{ width: `${colWidths[colKey]}px` }} />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-20 bg-white text-[11.5px] font-semibold text-slate-500 whitespace-nowrap shadow-[inset_0_-1px_0_0_#e2e8f0]">
              <tr>
                <th className="relative px-1.5 py-2.5 text-right">
                  <span>순위</span>
                  {renderResizeHandle("rank")}
                </th>
                <th className="relative px-1.5 py-2.5">
                  <span>종목코드</span>
                  {renderResizeHandle("ticker")}
                </th>
                <th className="relative pl-1.5 pr-3 py-2.5">
                  <span>기업명</span>
                  {renderResizeHandle("company")}
                </th>
                {renderSortableHeader(
                  "marketCap",
                  "marketCap",
                  "시가총액",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "per",
                  "per",
                  "PER",
                  "px-1.5 py-2.5 text-right",
                  HEADER_METRIC_TOOLTIP
                )}
                {renderSortableHeader(
                  "dividendYield",
                  "dividendYield",
                  "배당률",
                  "px-1.5 py-2.5 text-right",
                  HEADER_METRIC_TOOLTIP
                )}
                <th className="relative px-1.5 py-2.5">
                  <div className="flex items-center justify-between gap-1 pr-1">
                    <span>시장</span>
                    {renderFilterButton("market")}
                  </div>
                  {renderResizeHandle("market")}
                </th>
                <th className="relative px-1.5 py-2.5">
                  <div className="flex items-center justify-between gap-1 pr-1">
                    <span>섹터</span>
                    {renderFilterButton("sector")}
                  </div>
                  {renderResizeHandle("sector")}
                </th>
                <th className="relative px-1.5 py-2.5">
                  <div className="flex items-center justify-between gap-1 pr-1">
                    <span>산업</span>
                    {renderFilterButton("industry")}
                  </div>
                  {renderResizeHandle("industry")}
                </th>
                {renderSortableHeader(
                  "latestRevenue",
                  "revenue",
                  "매출액",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "latestNetIncome",
                  "netIncome",
                  "순이익",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "latestTotalAssets",
                  "totalAssets",
                  "총자산",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "latestTotalLiabilities",
                  "totalLiabilities",
                  "총부채",
                  "px-1.5 py-2.5 text-right"
                )}
                <th className="relative px-1.5 py-2.5 text-center">
                  <span>재무제표</span>
                  {renderResizeHandle("actions", true)}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoadingData && !data ? (
                LOADING_SKELETON_ROWS.map((rowIdx) => (
                  <tr
                    key={`skeleton-${rowIdx}`}
                    data-testid="screener-loading-skeleton"
                    className="animate-pulse bg-white"
                  >
                    <td className="px-1.5 py-2.5 text-right">
                      <span className="inline-block h-3 w-5 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5">
                      <span className="inline-block h-3.5 w-12 rounded bg-slate-200/80" />
                    </td>
                    <td className="pl-0.5 pr-2 py-2.5">
                      <span className="inline-block h-3.5 w-28 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2 text-right">
                      <span className="inline-block h-3.5 w-14 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5 text-right">
                      <span className="inline-block h-3.5 w-10 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5 text-right">
                      <span className="inline-block h-3.5 w-10 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5">
                      <span className="inline-block h-4 w-11 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5">
                      <span className="inline-block h-3.5 w-14 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5">
                      <span className="inline-block h-3.5 w-28 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5 text-right">
                      <span className="inline-block h-3.5 w-12 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5 text-right">
                      <span className="inline-block h-3.5 w-12 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5 text-right">
                      <span className="inline-block h-3.5 w-12 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2.5 text-right">
                      <span className="inline-block h-3.5 w-12 rounded bg-slate-200/80" />
                    </td>
                    <td className="px-1.5 py-2 text-center">
                      <span className="inline-block h-6 w-12 rounded bg-slate-200/80" />
                    </td>
                  </tr>
                ))
              ) : loadError && !data ? (
                <tr>
                  <td
                    colSpan={14}
                    className="px-4 py-16 text-center text-sm text-slate-600"
                  >
                    <p className="font-medium text-red-600">{loadError}</p>
                    <button
                      type="button"
                      onClick={() => setReloadToken((n) => n + 1)}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-[#1d68b8] bg-[#1d68b8] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#175496]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>다시 시도</span>
                    </button>
                  </td>
                </tr>
              ) : pageStocks.length === 0 ? (
                <tr>
                  <td
                    colSpan={14}
                    className="px-4 py-14 text-center text-sm text-slate-500"
                  >
                    <p>
                      {hasSearchQuery
                        ? `“${searchQuery.trim()}”에 해당하는 기업이 없습니다.`
                        : "선택한 필터 조건에 해당하는 기업이 없습니다."}
                    </p>
                    <div className="mt-2 flex items-center justify-center gap-2">
                      {hasSearchQuery && (
                        <button
                          type="button"
                          onClick={() => handleSearchChange("")}
                          className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          검색 초기화
                        </button>
                      )}
                      {hasActiveColumnFilters && (
                        <button
                          type="button"
                          onClick={handleResetAllFilters}
                          className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          전체 필터 초기화
                        </button>
                      )}
                      {hasActiveNoteFilter && (
                        <button
                          type="button"
                          onClick={handleResetNoteFilters}
                          className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          메모 필터 초기화
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                pageStocks.map((stock) => {
                  const noteKey = normalizeTickerKey(stock.ticker);
                  const stockNote = notes[noteKey];
                  const hasMemoText = Boolean(
                    stockNote && stockNote.memo.trim() !== ""
                  );
                  const isPass = stockNote?.status === "pass";
                  const isNoteOpen =
                    openNote !== null &&
                    normalizeTickerKey(openNote.ticker) === noteKey;
                  const isActiveRow =
                    (activeHoverKey?.startsWith(`${stock.ticker}:`) ?? false) ||
                    isNoteOpen;

                  let noteBtnClass =
                    "opacity-0 group-hover/row:opacity-60 hover:!opacity-100 focus-visible:opacity-100 text-slate-400 hover:bg-slate-100 hover:text-slate-600";
                  if (stockNote?.status === "watch") {
                    noteBtnClass =
                      "opacity-100 bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200 hover:bg-emerald-100 hover:text-emerald-700";
                  } else if (stockNote?.status === "hold") {
                    noteBtnClass =
                      "opacity-100 bg-amber-50 text-amber-600 ring-1 ring-amber-200 hover:bg-amber-100 hover:text-amber-700";
                  } else if (stockNote?.status === "pass") {
                    noteBtnClass =
                      "opacity-100 bg-slate-100 text-slate-500 ring-1 ring-slate-300 hover:bg-slate-200 hover:text-slate-700";
                  } else if (hasMemoText) {
                    noteBtnClass =
                      "opacity-100 bg-[#e8f1fb] text-[#1d68b8] ring-1 ring-[#1d68b8]/30 hover:bg-[#d8e8fa]";
                  } else if (isNoteOpen) {
                    noteBtnClass =
                      "opacity-100 bg-[#e8f1fb] text-[#1d68b8] ring-1 ring-[#1d68b8]/30";
                  }

                  const marketText = stock.market || "-";
                  const sectorText = stock.sector || "-";
                  const industryText = stock.industry || "-";

                  const metrics: {
                    key: MetricKey;
                    latest: number | null;
                    history: typeof stock.revenueHistory;
                    padClass: string;
                  }[] = [
                    {
                      key: "revenue",
                      latest: stock.latestRevenue,
                      history: stock.revenueHistory,
                      padClass: "px-1.5",
                    },
                    {
                      key: "netIncome",
                      latest: stock.latestNetIncome,
                      history: stock.netIncomeHistory,
                      padClass: "px-1.5",
                    },
                    {
                      key: "totalAssets",
                      latest: stock.latestTotalAssets,
                      history: stock.assetsHistory,
                      padClass: "px-1.5",
                    },
                    {
                      key: "totalLiabilities",
                      latest: stock.latestTotalLiabilities,
                      history: stock.liabilitiesHistory,
                      padClass: "px-1.5",
                    },
                  ];
                  const perDisplay = formatPerCell(
                    stock.per,
                    stock.latestNetIncome
                  );

                  return (
                    <tr
                      key={stock.ticker}
                      data-note-status={stockNote?.status ?? undefined}
                      className={`group/row transition-colors ${
                        isActiveRow
                          ? "bg-[#e8f1fb]"
                          : "bg-white hover:bg-[#f1f6fc]"
                      } ${isPass ? "opacity-60" : ""}`}
                    >
                      <td className="px-1.5 py-2 text-right text-xs text-slate-400 tabular-nums">
                        {stock.rank.toLocaleString()}
                      </td>
                      <td className="px-1.5 py-2 font-bold text-[#1d68b8] tabular-nums whitespace-nowrap">
                        {stock.ticker}
                      </td>
                      <td className="min-w-0 pl-0.5 pr-2 py-2 text-slate-800">
                        <div className="flex min-w-0 items-center justify-between gap-1">
                          <div className="min-w-0 flex-1">
                            <CompanyHoverCell
                              stock={stock}
                              description={descriptions[stock.ticker]}
                              isOpen={activeHoverKey === `${stock.ticker}:company`}
                              onOpenChange={(open) =>
                                handleHoverOpenChange(
                                  `${stock.ticker}:company`,
                                  open
                                )
                              }
                            />
                          </div>
                          {stock.fsType && (
                            <span
                              title={
                                stock.fsType === "CFS"
                                  ? "연결재무제표(CFS)"
                                  : "별도재무제표(OFS)"
                              }
                              className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium leading-none ${
                                stock.fsType === "CFS"
                                  ? "bg-slate-100 text-slate-500"
                                  : "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80"
                              }`}
                            >
                              {stock.fsType === "CFS" ? "연결" : "별도"}
                            </span>
                          )}
                          <button
                            type="button"
                            data-note-trigger={stock.ticker}
                            aria-label={`${stock.ticker} 메모${
                              stockNote?.status
                                ? ` (${NOTE_STATUS_LABELS[stockNote.status]})`
                                : hasMemoText
                                ? " (작성됨)"
                                : ""
                            }`}
                            aria-expanded={isNoteOpen}
                            onMouseDown={(e) => e.stopPropagation()}
                            onMouseEnter={(e) => {
                              setActiveHoverKey((prev) =>
                                prev === `${stock.ticker}:company` ? null : prev
                              );
                              if (stockNote) {
                                handleShowNotePreview(
                                  stock.ticker,
                                  e.currentTarget
                                );
                              }
                            }}
                            onMouseLeave={() => {
                              setHoveredNotePreview((prev) =>
                                prev && prev.ticker === noteKey ? null : prev
                              );
                            }}
                            onClick={(e) => handleOpenNotePopover(stock, e)}
                            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-all focus:outline-none ${noteBtnClass}`}
                          >
                            <StickyNote className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums whitespace-nowrap">
                        <PriceHistoryCard
                          ticker={stock.ticker}
                          company={stock.company}
                          marketCap={stock.marketCap}
                          price={stock.price}
                          isOpen={activeHoverKey === `${stock.ticker}:price`}
                          onOpenChange={(open) =>
                            handleHoverOpenChange(`${stock.ticker}:price`, open)
                          }
                        />
                      </td>
                      <td
                        className={`px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${
                          perDisplay.isNull
                            ? "text-slate-400"
                            : "text-slate-800"
                        }`}
                        title={perDisplay.title}
                      >
                        {perDisplay.text}
                      </td>
                      <td className="px-1.5 py-2 text-right whitespace-nowrap">
                        <DividendHoverCell
                          ticker={stock.ticker}
                          company={stock.company}
                          fsType={stock.fsType}
                          dividendYield={stock.dividendYield}
                          history={stock.dividendsHistory}
                          isOpen={activeHoverKey === `${stock.ticker}:dividend`}
                          onOpenChange={(open) =>
                            handleHoverOpenChange(
                              `${stock.ticker}:dividend`,
                              open
                            )
                          }
                        />
                      </td>
                      <td
                        className="truncate px-1.5 py-2 text-slate-700"
                        title={marketText}
                      >
                        <span
                          className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-medium leading-none ${
                            marketText === "KOSPI"
                              ? "bg-blue-50/80 text-[#1d68b8]"
                              : marketText === "KOSDAQ"
                              ? "bg-teal-50/80 text-teal-700"
                              : "text-slate-600"
                          }`}
                        >
                          {marketText}
                        </span>
                      </td>
                      <td
                        className="truncate px-1.5 py-2 text-slate-700"
                        title={sectorText}
                      >
                        {sectorText}
                      </td>
                      <td
                        className="truncate px-1.5 py-2 text-slate-600"
                        title={industryText}
                      >
                        {industryText}
                      </td>
                      {metrics.map((m) => {
                        const hoverKey = `${stock.ticker}:${m.key}`;
                        return (
                          <td
                            key={m.key}
                            className={`${m.padClass} py-2 text-right whitespace-nowrap`}
                          >
                            <MetricHoverCell
                              ticker={stock.ticker}
                              company={stock.company}
                              fsType={stock.fsType}
                              metricKey={m.key}
                              latestValue={m.latest}
                              history={m.history}
                              isOpen={activeHoverKey === hoverKey}
                              onOpenChange={(open) =>
                                handleHoverOpenChange(hoverKey, open)
                              }
                            />
                          </td>
                        );
                      })}
                      <td className="px-1.5 py-1.5 text-center whitespace-nowrap">
                        {(() => {
                          const isDownloadingExcel = downloadingTickers.has(
                            stock.ticker
                          );
                          return (
                            <button
                              type="button"
                              data-report-menu-trigger="true"
                              onClick={(e) => handleOpenReportMenu(stock, e)}
                              aria-haspopup="menu"
                              aria-expanded={reportMenu?.ticker === stock.ticker}
                              aria-label={`${stock.company} (${stock.ticker}) 재무제표 및 공시 조회`}
                              title={
                                isDownloadingExcel
                                  ? "10개년 재무제표 엑셀 생성 중..."
                                  : undefined
                              }
                              className={`inline-flex items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                                isDownloadingExcel
                                  ? "border-[#1d68b8] bg-[#f1f6fc] text-[#1d68b8]"
                                  : reportMenu?.ticker === stock.ticker
                                  ? "border-[#1d68b8] bg-[#e8f1fb] text-[#1d68b8]"
                                  : "border-slate-200 bg-white text-slate-700 hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
                              }`}
                            >
                              {isDownloadingExcel ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1d68b8]" />
                                  <span>생성중</span>
                                </>
                              ) : (
                                <>
                                  <FileSpreadsheet className="h-3.5 w-3.5 text-[#1d68b8]" />
                                  <span>조회</span>
                                </>
                              )}
                            </button>
                          );
                        })()}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-4 flex flex-col items-center justify-between gap-3 text-xs text-slate-500 sm:flex-row">
          <div className="tabular-nums">
            {isLoadingData && !data ? (
              <span>종목 데이터를 불러오는 중...</span>
            ) : loadError && !data ? (
              <span className="text-red-600">데이터를 불러오지 못했습니다.</span>
            ) : (
              <>
                총{" "}
                <span className="font-medium text-slate-700">
                  {sortedStocks.length.toLocaleString()}
                </span>
                개 중{" "}
                <span className="font-medium text-slate-700">
                  {showingFrom.toLocaleString()}&ndash;
                  {showingTo.toLocaleString()}
                </span>{" "}
                표시
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <nav
              aria-label="페이지네이션"
              className="flex items-center gap-1 select-none"
            >
              <button
                type="button"
                onClick={() => handlePageChange(safePage - 1)}
                disabled={safePage <= 1}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                이전
              </button>

              {pageNumbers.map((item, idx) =>
                item === "ellipsis" ? (
                  <span
                    key={`ellipsis-${idx}`}
                    className="px-1.5 py-1 text-slate-400"
                  >
                    &hellip;
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => handlePageChange(item)}
                    aria-current={item === safePage ? "page" : undefined}
                    className={`min-w-[32px] rounded border px-2 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                      item === safePage
                        ? "border-[#1d68b8] bg-[#1d68b8] text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {item}
                  </button>
                )
              )}

              <button
                type="button"
                onClick={() => handlePageChange(safePage + 1)}
                disabled={safePage >= totalPages}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
              >
                다음
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </nav>

            {totalPages > 7 && (
              <form
                onSubmit={handlePageJumpSubmit}
                className="flex items-center gap-1.5 border-l border-slate-200 pl-2"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  value={pageInput}
                  onChange={(e) =>
                    setPageInput(e.target.value.replace(/[^0-9]/g, ""))
                  }
                  aria-label="이동할 페이지 번호"
                  className="w-12 rounded border border-slate-200 bg-white px-2 py-1 text-center text-xs text-slate-700 tabular-nums focus:border-[#1d68b8] focus:outline-none"
                />
                <span className="text-slate-400 tabular-nums">
                  / {totalPages}
                </span>
                <button
                  type="submit"
                  className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  이동
                </button>
              </form>
            )}
          </div>
        </div>
      </main>

      {openFilter && (
        <ColumnFilterPopover
          colKey={openFilter.colKey}
          top={openFilter.top}
          left={openFilter.left}
          categoryOptions={
            isCategoryFilterKey(openFilter.colKey)
              ? categoryOptionsByCol[openFilter.colKey]
              : undefined
          }
          selectedValues={
            isCategoryFilterKey(openFilter.colKey)
              ? categoryFilters[openFilter.colKey]
              : undefined
          }
          numericFilter={
            !isCategoryFilterKey(openFilter.colKey)
              ? numericFilters[openFilter.colKey]
              : undefined
          }
          onChangeCategory={handleCategoryFilterChange}
          onChangeNumeric={handleNumericFilterChange}
          onClose={() => setOpenFilter(null)}
        />
      )}

      {hoveredNotePreview &&
        notes[hoveredNotePreview.ticker] &&
        (!openNote ||
          normalizeTickerKey(openNote.ticker) !== hoveredNotePreview.ticker) && (
          <div
            role="tooltip"
            data-note-preview={hoveredNotePreview.ticker}
            style={{
              top: hoveredNotePreview.top,
              left: hoveredNotePreview.left,
            }}
            className="pointer-events-none fixed z-50 w-[264px] rounded-xl border border-slate-200/90 bg-white p-3 text-xs shadow-[0_12px_32px_rgba(15,23,42,0.16)]"
          >
            {(() => {
              const previewNote = notes[hoveredNotePreview.ticker];
              const statusLabel = previewNote.status
                ? NOTE_STATUS_LABELS[previewNote.status]
                : null;
              const badgeClass =
                previewNote.status === "watch"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : previewNote.status === "hold"
                  ? "border-amber-200 bg-amber-50 text-amber-700"
                  : "border-slate-200 bg-slate-100 text-slate-600";
              const dateText = formatNoteDate(previewNote.updatedAt);

              return (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-[#1d68b8]">
                        {hoveredNotePreview.ticker}
                      </span>
                      {statusLabel && (
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass}`}
                        >
                          [{statusLabel}]
                        </span>
                      )}
                    </div>
                    {dateText && (
                      <span className="text-[10.5px] text-slate-400 tabular-nums">
                        {dateText}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-700">
                    {previewNote.memo.trim()
                      ? previewNote.memo
                      : "작성된 텍스트 메모 없음"}
                  </p>
                </>
              );
            })()}
          </div>
        )}

      {openNote && (
        <TickerNotePopover
          key={openNote.ticker}
          ticker={openNote.ticker}
          company={openNote.company}
          top={openNote.top}
          left={openNote.left}
          note={notes[normalizeTickerKey(openNote.ticker)]}
          onSave={handleSaveNote}
          onDelete={handleDeleteNote}
          onClose={() => setOpenNote(null)}
        />
      )}

      {reportMenu && (
        <div
          ref={reportMenuRef}
          role="menu"
          aria-label={`${reportMenu.company} (${reportMenu.ticker}) 재무제표 및 공시 링크`}
          style={{ top: reportMenu.top, left: reportMenu.left }}
          className="fixed z-40 w-[276px] overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-1.5 text-[11px] font-semibold text-slate-600">
            <span className="truncate">{reportMenu.company}</span>
            <span className="ml-2 shrink-0 text-[#1d68b8] tabular-nums">
              {reportMenu.ticker}
            </span>
          </div>
          {(() => {
            const isDownloading = downloadingTickers.has(reportMenu.ticker);
            const isExhausted = isQuotaExhausted;
            const hasCorpCode = /^\d{8}$/.test(reportMenu.corpCode);
            const isDisabled = isDownloading || isExhausted || !hasCorpCode;
            return (
              <button
                type="button"
                role="menuitem"
                data-testid="excel-download-menuitem"
                disabled={isDisabled}
                onClick={() => handleDownloadExcel(reportMenu)}
                className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left transition-colors ${
                  isExhausted || !hasCorpCode
                    ? "cursor-not-allowed bg-slate-50/70 opacity-70"
                    : isDownloading
                    ? "cursor-wait bg-[#f1f6fc]"
                    : "bg-emerald-50/35 hover:bg-emerald-50/80"
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {isDownloading ? (
                    <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#1d68b8]" />
                  ) : (
                    <Download
                      className={`mt-0.5 h-4 w-4 shrink-0 ${
                        isExhausted ? "text-red-500" : "text-[#16a34a]"
                      }`}
                    />
                  )}
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <span>
                        {isDownloading
                          ? "생성 중..."
                          : "10개년 재무제표 엑셀 (.xlsx)"}
                      </span>
                    </div>
                    <div
                      className={`text-[11px] ${
                        isExhausted ? "text-red-600" : "text-slate-500"
                      }`}
                    >
                      {isDownloading
                        ? "OpenDART 10개년 수집 중 (약 3~8초)..."
                        : !hasCorpCode
                        ? "DART 고유번호 없음"
                        : isExhausted
                        ? "오늘 한도(30회) 소진 · 내일 00:00 초기화"
                        : "재무상태표·손익·현금흐름표 (억원)"}
                    </div>
                  </div>
                </div>
                {downloadQuota !== null && downloadQuota.limit > 0 && (
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                      isExhausted
                        ? "bg-red-100 text-red-700"
                        : downloadQuota.remaining <= 5
                        ? "bg-amber-100 text-amber-700"
                        : "bg-emerald-100 text-emerald-700"
                    }`}
                  >
                    {downloadQuota.remaining}/{downloadQuota.limit}
                  </span>
                )}
              </button>
            );
          })()}
          <a
            href={`https://m.stock.naver.com/domestic/stock/${encodeURIComponent(
              reportMenu.ticker
            )}/finance/annual`}
            target="_blank"
            rel="noopener noreferrer"
            role="menuitem"
            onClick={() => setReportMenu(null)}
            className="flex w-full items-start justify-between gap-2 border-t border-slate-100 px-3 py-2 text-left transition-colors hover:bg-[#f1f6fc]"
          >
            <div className="flex items-start gap-2.5">
              <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-[#16a34a]" />
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  네이버 증권 재무 (연간)
                </div>
                <div className="text-[11px] text-slate-500">
                  손익·재무상태·투자지표 요약
                </div>
              </div>
            </div>
            <ExternalLink className="mt-1 h-3 w-3 shrink-0 text-slate-400" />
          </a>
          <a
            href={`https://stock.naver.com/domestic/stock/${encodeURIComponent(
              reportMenu.ticker
            )}/info/company`}
            target="_blank"
            rel="noopener noreferrer"
            role="menuitem"
            onClick={() => setReportMenu(null)}
            className="flex w-full items-start justify-between gap-2 border-t border-slate-100 px-3 py-2 text-left transition-colors hover:bg-[#f1f6fc]"
          >
            <div className="flex items-start gap-2.5">
              <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-[#1d68b8]" />
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  네이버 증권 기업현황
                </div>
                <div className="text-[11px] text-slate-500">
                  주요 제품·지분구조·컨센서스
                </div>
              </div>
            </div>
            <ExternalLink className="mt-1 h-3 w-3 shrink-0 text-slate-400" />
          </a>
          <a
            href={`https://dart.fss.or.kr/dsab001/main.do?autoSearch=true&textCrpNm=${encodeURIComponent(
              reportMenu.ticker
            )}`}
            target="_blank"
            rel="noopener noreferrer"
            role="menuitem"
            onClick={() => setReportMenu(null)}
            className="flex w-full items-start justify-between gap-2 border-t border-slate-100 px-3 py-2 text-left transition-colors hover:bg-[#f1f6fc]"
          >
            <div className="flex items-start gap-2.5">
              <Landmark className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  DART 전자공시 (사업보고서)
                </div>
                <div className="text-[11px] text-slate-500">
                  금융감독원 공식 공시 원문 조회
                </div>
              </div>
            </div>
            <ExternalLink className="mt-1 h-3 w-3 shrink-0 text-slate-400" />
          </a>
        </div>
      )}

      {toast && (
        <div
          role="alert"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-start gap-2.5 rounded-lg border px-4 py-3 text-xs shadow-lg ${
            toast.type === "error"
              ? "border-red-200 bg-red-50 text-red-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          }`}
        >
          <div className="flex-1 space-y-2">
            <p className="leading-relaxed">{toast.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="알림 닫기"
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
