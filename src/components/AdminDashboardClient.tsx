"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Building2,
  Download,
  Eye,
  ListOrdered,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  Users,
} from "lucide-react";
import AdminDownloadLogsTab from "@/components/AdminDownloadLogsTab";
import AdminStockDetailDrawer from "@/components/AdminStockDetailDrawer";
import AdminStocksTab from "@/components/AdminStocksTab";
import {
  DEVICE_LABELS,
  RANGE_OPTIONS,
  formatConversionRate,
  formatCount,
  formatKstDateTime,
} from "@/lib/admin-format";
import type {
  AdminStatsResponse,
  AdminTabKey,
  DailyStatPoint,
  StatsRangeKey,
} from "@/types/analytics";

interface AdminDashboardClientProps {
  initialAuthenticated: boolean;
  isSecretConfigured: boolean;
  initialTab?: AdminTabKey;
}

const TAB_OPTIONS: {
  key: AdminTabKey;
  label: string;
  icon: typeof BarChart3;
}[] = [
  { key: "overview", label: "전체 요약", icon: BarChart3 },
  { key: "stocks", label: "종목별 통계", icon: Building2 },
  { key: "logs", label: "다운로드 로그", icon: ListOrdered },
];

function selectDailyTickIndices(daily: DailyStatPoint[]): number[] {
  const len = daily.length;
  if (len <= 1) return len === 1 ? [0] : [];
  if (len <= 6) {
    return Array.from({ length: len }, (_, i) => i);
  }
  const targetCount = 6;
  const indices: number[] = [];
  for (let i = 0; i < targetCount; i += 1) {
    const idx = Math.round((i * (len - 1)) / (targetCount - 1));
    if (indices[indices.length - 1] !== idx) {
      indices.push(idx);
    }
  }
  return indices;
}

function DailyTrendSvgChart({ daily }: { daily: DailyStatPoint[] }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 820;
  const height = 240;
  const padLeft = 48;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const maxVal = useMemo(() => {
    let peak = 1;
    for (const pt of daily) {
      peak = Math.max(peak, pt.uniqueVisitors, pt.pageViews, pt.downloads);
    }
    return peak;
  }, [daily]);

  const toX = (index: number) =>
    daily.length > 1
      ? padLeft + (index / (daily.length - 1)) * plotWidth
      : padLeft + plotWidth * 0.5;

  const toY = (value: number) =>
    padTop + (1 - Math.max(0, value) / maxVal) * plotHeight;

  const buildPolyline = (pick: (pt: DailyStatPoint) => number): string => {
    if (daily.length === 0) return "";
    if (daily.length === 1) {
      const y = toY(pick(daily[0])).toFixed(2);
      return `${padLeft},${y} ${(padLeft + plotWidth).toFixed(2)},${y}`;
    }
    return daily
      .map((pt, idx) => `${toX(idx).toFixed(2)},${toY(pick(pt)).toFixed(2)}`)
      .join(" ");
  };

  const uvPoints = buildPolyline((pt) => pt.uniqueVisitors);
  const pvPoints = buildPolyline((pt) => pt.pageViews);
  const dlPoints = buildPolyline((pt) => pt.downloads);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const value = Math.round(maxVal * ratio);
    return { value, y: toY(value) };
  });

  const xTickIndices = useMemo(() => selectDailyTickIndices(daily), [daily]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || daily.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * width;
    if (daily.length === 1) {
      setHoverIdx(0);
      return;
    }
    const ratio = Math.max(
      0,
      Math.min(1, (svgX - padLeft) / Math.max(1, plotWidth))
    );
    setHoverIdx(Math.round(ratio * (daily.length - 1)));
  };

  const activePoint =
    hoverIdx !== null && daily[hoverIdx] ? daily[hoverIdx] : null;
  const activeX = hoverIdx !== null ? toX(hoverIdx) : 0;

  if (daily.length === 0) {
    return (
      <div className="flex h-[240px] items-center justify-center text-xs text-slate-400">
        표시할 일별 통계 데이터가 없습니다.
      </div>
    );
  }

  return (
    <div className="relative select-none">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        className="block h-[240px] w-full"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
        aria-label="일별 방문자 및 다운로드 추이 그래프"
      >
        {yTicks.map((tick, idx) => (
          <g key={`y-${idx}`}>
            <line
              x1={padLeft}
              y1={tick.y}
              x2={padLeft + plotWidth}
              y2={tick.y}
              stroke={idx === 0 ? "#cbd5e1" : "#eef2f6"}
              strokeWidth={1}
            />
            <text
              x={padLeft - 8}
              y={tick.y + 3.5}
              textAnchor="end"
              fill="#64748b"
              fontSize={11}
              className="tabular-nums"
            >
              {formatCount(tick.value)}
            </text>
          </g>
        ))}

        <polyline
          fill="none"
          stroke="#0ea5e9"
          strokeWidth={1.8}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={pvPoints}
        />
        <polyline
          fill="none"
          stroke="#1d68b8"
          strokeWidth={2.2}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={uvPoints}
        />
        <polyline
          fill="none"
          stroke="#16a34a"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={dlPoints}
        />

        {xTickIndices.map((idx, orderIdx) => {
          const pt = daily[idx];
          if (!pt) return null;
          const x = toX(idx);
          const anchor =
            orderIdx === 0
              ? "start"
              : orderIdx === xTickIndices.length - 1
              ? "end"
              : "middle";
          return (
            <text
              key={`x-${idx}-${pt.date}`}
              x={x}
              y={height - 8}
              textAnchor={anchor}
              fill="#64748b"
              fontSize={11}
              className="tabular-nums"
            >
              {pt.date.slice(5)}
            </text>
          );
        })}

        {activePoint && (
          <g>
            <line
              x1={activeX}
              y1={padTop}
              x2={activeX}
              y2={padTop + plotHeight}
              stroke="#94a3b8"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            <circle
              cx={activeX}
              cy={toY(activePoint.pageViews)}
              r={3.2}
              fill="#0ea5e9"
              stroke="#ffffff"
              strokeWidth={1.5}
            />
            <circle
              cx={activeX}
              cy={toY(activePoint.uniqueVisitors)}
              r={3.8}
              fill="#1d68b8"
              stroke="#ffffff"
              strokeWidth={1.5}
            />
            <circle
              cx={activeX}
              cy={toY(activePoint.downloads)}
              r={3.5}
              fill="#16a34a"
              stroke="#ffffff"
              strokeWidth={1.5}
            />
          </g>
        )}
      </svg>

      {activePoint && (
        <div
          className="pointer-events-none absolute top-2 rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-xs shadow-md tabular-nums"
          style={{
            left: activeX > width * 0.55 ? 56 : undefined,
            right: activeX <= width * 0.55 ? 20 : undefined,
          }}
        >
          <div className="font-semibold text-slate-800">{activePoint.date}</div>
          <div className="mt-1 flex flex-col gap-0.5 text-[11px]">
            <span className="text-[#1d68b8]">
              순방문자(UV): <strong>{formatCount(activePoint.uniqueVisitors)}</strong>
            </span>
            <span className="text-sky-600">
              페이지뷰(PV): <strong>{formatCount(activePoint.pageViews)}</strong>
            </span>
            <span className="text-emerald-600">
              엑셀 다운로드: <strong>{formatCount(activePoint.downloads)}</strong>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminDashboardClient({
  initialAuthenticated,
  isSecretConfigured,
  initialTab = "overview",
}: AdminDashboardClientProps) {
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [password, setPassword] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTabKey>(initialTab);
  const [days, setDays] = useState<StatsRangeKey>("30");
  const [refreshNonce, setRefreshNonce] = useState<number>(0);

  const [stats, setStats] = useState<AdminStatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(initialAuthenticated);
  const [statsError, setStatsError] = useState<string | null>(null);

  const [selectedTicker, setSelectedTicker] = useState<string | null>(null);
  const [logsTickerFilter, setLogsTickerFilter] = useState<string | null>(null);

  const switchTab = useCallback((nextTab: AdminTabKey) => {
    setActiveTab(nextTab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (nextTab === "overview") {
        url.searchParams.delete("tab");
      } else {
        url.searchParams.set("tab", nextTab);
      }
      window.history.replaceState(null, "", url.pathname + url.search);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopState = () => {
      const tabParam = new URLSearchParams(window.location.search).get("tab");
      if (tabParam === "stocks" || tabParam === "logs") {
        setActiveTab(tabParam);
      } else {
        setActiveTab("overview");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const handleUnauthorized = useCallback(() => {
    setAuthenticated(false);
    setStats(null);
    setSelectedTicker(null);
  }, []);

  const fetchStats = useCallback(
    async (targetDays: StatsRangeKey) => {
      setStatsLoading(true);
      setStatsError(null);
      try {
        const res = await fetch(
          `/api/admin/stats?days=${encodeURIComponent(targetDays)}`,
          {
            cache: "no-store",
            credentials: "same-origin",
          }
        );

        if (res.status === 401) {
          handleUnauthorized();
          return;
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const payload = (await res.json()) as AdminStatsResponse;
        setStats(payload);
      } catch {
        setStatsError("운영 통계를 불러오는 중 오류가 발생했습니다.");
      } finally {
        setStatsLoading(false);
      }
    },
    [handleUnauthorized]
  );

  useEffect(() => {
    if (!authenticated) return;
    void fetchStats(days);
  }, [authenticated, days, fetchStats]);

  const handleRefreshAll = () => {
    if (!authenticated) return;
    void fetchStats(days);
    setRefreshNonce((n) => n + 1);
  };

  const handleViewLogsForTicker = useCallback(
    (ticker: string) => {
      setSelectedTicker(null);
      setLogsTickerFilter(ticker);
      switchTab("logs");
    },
    [switchTab]
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authLoading) return;
    setAuthError(null);

    if (!password.trim()) {
      setAuthError("관리자 비밀번호를 입력해 주세요.");
      return;
    }

    setAuthLoading(true);
    try {
      const res = await fetch("/api/admin/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ password }),
      });

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;

      if (!res.ok) {
        setAuthError(payload?.error || "관리자 인증에 실패했습니다.");
        return;
      }

      setPassword("");
      setAuthenticated(true);
    } catch {
      setAuthError("네트워크 오류로 로그인하지 못했습니다.");
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch("/api/admin/auth", {
        method: "DELETE",
        credentials: "same-origin",
      });
    } catch {
      // Clear local client state even on transient network errors.
    }
    setAuthenticated(false);
    setStats(null);
    setSelectedTicker(null);
    setPassword("");
    setAuthError(null);
  };

  if (!authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
        <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#e8f1fb] text-[#1d68b8]">
              <Lock className="h-4 w-4" />
            </span>
            <div>
              <h1 className="text-base font-bold text-slate-900">
                국내 스크리너 운영 통계
              </h1>
              <p className="text-xs text-slate-500">
                관리자 비밀번호로 인증해 주세요.
              </p>
            </div>
          </div>

          {!isSecretConfigured && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              서버 환경 변수 <code className="font-semibold">ADMIN_SECRET</code>
              이 설정되지 않아 로그인할 수 없습니다.
            </div>
          )}

          <form onSubmit={handleLogin} className="mt-5 space-y-3">
            <div>
              <label
                htmlFor="admin-password-input"
                className="block text-xs font-medium text-slate-700"
              >
                관리자 비밀번호
              </label>
              <input
                id="admin-password-input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                autoFocus
                placeholder="비밀번호 입력"
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
              />
            </div>

            {authError && (
              <p
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
              >
                {authError}
              </p>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="flex w-full items-center justify-center gap-1.5 rounded-md bg-[#1d68b8] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#175496] disabled:opacity-60"
            >
              {authLoading && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{authLoading ? "확인 중..." : "로그인"}</span>
            </button>
          </form>

          <div className="mt-4 border-t border-slate-100 pt-3 text-center">
            <Link
              href="/"
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 transition-colors hover:text-[#1d68b8]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>스크리너로 돌아가기</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const todayUv = stats?.today?.uniqueVisitors ?? 0;
  const todayPv = stats?.today?.pageViews ?? 0;
  const todayDl = stats?.today?.downloads ?? 0;
  const totalUv = stats?.totals?.uniqueVisitors ?? 0;
  const totalPv = stats?.totals?.pageViews ?? 0;
  const totalDl = stats?.totals?.downloads ?? 0;
  const trackingSince = stats?.totals?.trackingSince ?? null;

  const dailyAscending = stats?.daily ?? [];
  const dailyDescending = [...dailyAscending].reverse();
  const topStocks10 = (stats?.topStocks ?? []).slice(0, 10);
  const recentDownloads10 = (stats?.recentDownloads ?? []).slice(0, 10);

  return (
    <div className="min-h-screen bg-slate-50/70 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#e8f1fb] text-[#1d68b8]">
              <BarChart3 className="h-4 w-4" />
            </span>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-slate-900">
                국내 스크리너 운영 통계
              </h1>
              <p className="text-xs text-slate-500">
                일일·누계 방문자(UV/PV) 및 10개년 재무제표 엑셀 다운로드 현황
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="조회 기간"
              className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5"
            >
              {RANGE_OPTIONS.map((opt) => {
                const active = days === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDays(opt.key)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? "bg-white font-semibold text-[#1d68b8] shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={statsLoading}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8] disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${statsLoading ? "animate-spin" : ""}`}
              />
              <span>새로고침</span>
            </button>

            <Link
              href="/"
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>스크리너로 이동</span>
            </Link>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>로그아웃</span>
            </button>
          </div>
        </div>

        <div className="mx-auto max-w-[1280px] border-t border-slate-100 px-4 sm:px-6">
          <nav
            role="tablist"
            aria-label="관리자 통계 탭"
            className="-mb-px flex gap-1 overflow-x-auto"
          >
            {TAB_OPTIONS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => switchTab(tab.key)}
                  className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition-colors ${
                    active
                      ? "border-[#1d68b8] text-[#1d68b8]"
                      : "border-transparent text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-[1280px] space-y-5 px-4 py-5 sm:px-6">
        {stats && (!stats.configured || stats.setupRequired) && (
          <div
            data-testid="admin-setup-banner"
            className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3.5 text-xs text-amber-900"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="space-y-1">
              <p className="font-semibold">
                Supabase 통계 데이터베이스 초기 설정이 필요합니다.
              </p>
              <p className="text-amber-800">
                {stats.message ||
                  "환경 변수(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)를 설정하고 Supabase SQL Editor에서 supabase/kr_analytics_setup.sql을 실행하면 실시간 집계가 시작됩니다."}
              </p>
            </div>
          </div>
        )}

        {activeTab === "overview" && (
          <>
            {statsError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
                {statsError}
              </div>
            )}

            <section
              aria-label="핵심 지표"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            >
              <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                  <span>오늘 방문자 (KST)</span>
                  <Users className="h-4 w-4 text-[#1d68b8]" />
                </div>
                <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
                  {formatCount(todayUv)}
                  <span className="ml-1 text-sm font-medium text-slate-500">
                    명
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-500 tabular-nums">
                  오늘 페이지뷰(PV) {formatCount(todayPv)}회
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                  <span>누계 방문자</span>
                  <Eye className="h-4 w-4 text-sky-500" />
                </div>
                <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
                  {formatCount(totalUv)}
                  <span className="ml-1 text-sm font-medium text-slate-500">
                    명
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-500 tabular-nums">
                  누계 페이지뷰(PV) {formatCount(totalPv)}회
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                  <span>오늘 엑셀 다운로드</span>
                  <Download className="h-4 w-4 text-emerald-600" />
                </div>
                <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
                  {formatCount(todayDl)}
                  <span className="ml-1 text-sm font-medium text-slate-500">
                    건
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-500 tabular-nums">
                  전환율(DL/UV) {formatConversionRate(todayDl, todayUv)}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                  <span>누계 엑셀 다운로드</span>
                  <BarChart3 className="h-4 w-4 text-emerald-600" />
                </div>
                <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
                  {formatCount(totalDl)}
                  <span className="ml-1 text-sm font-medium text-slate-500">
                    건
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-500 tabular-nums">
                  {trackingSince
                    ? `최초 집계일 ${trackingSince}`
                    : "최초 집계 대기 중"}
                </div>
              </div>
            </section>

            <section className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    일별 방문 · 다운로드 추이
                  </h2>
                  <p className="text-xs text-slate-500">
                    KST 기준 선택 기간 시계열 (마우스를 올리면 상세 수치가
                    표시됩니다)
                  </p>
                </div>
                <div className="flex items-center gap-3 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-[#1d68b8]" />
                    순방문자(UV)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-sky-500" />
                    페이지뷰(PV)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
                    엑셀 다운로드
                  </span>
                </div>
              </div>

              {statsLoading && !stats ? (
                <div className="flex h-[240px] items-center justify-center text-xs text-slate-400">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#1d68b8]" />
                  추이 데이터를 불러오는 중...
                </div>
              ) : (
                <DailyTrendSvgChart daily={dailyAscending} />
              )}
            </section>

            <section className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <div className="rounded-xl border border-slate-200/90 bg-white shadow-xs">
                <div className="border-b border-slate-100 px-4 py-3">
                  <h2 className="text-sm font-bold text-slate-900">
                    일별 통계
                  </h2>
                </div>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-semibold">날짜</th>
                        <th className="px-3 py-2 text-right font-semibold">
                          UV
                        </th>
                        <th className="px-3 py-2 text-right font-semibold">
                          PV
                        </th>
                        <th className="px-3 py-2 text-right font-semibold">
                          DL
                        </th>
                        <th className="px-3 py-2 text-right font-semibold">
                          전환율
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {dailyDescending.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-3 py-8 text-center text-slate-400"
                          >
                            집계된 일별 데이터가 없습니다.
                          </td>
                        </tr>
                      ) : (
                        dailyDescending.map((row) => (
                          <tr key={row.date} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2 font-medium text-slate-700">
                              {row.date}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-800">
                              {formatCount(row.uniqueVisitors)}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-600">
                              {formatCount(row.pageViews)}
                            </td>
                            <td className="px-3 py-2 text-right font-semibold text-emerald-700">
                              {formatCount(row.downloads)}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-500">
                              {formatConversionRate(
                                row.downloads,
                                row.uniqueVisitors
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white shadow-xs">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                  <h2 className="text-sm font-bold text-slate-900">
                    인기 다운로드 종목 TOP 10
                  </h2>
                  <button
                    type="button"
                    onClick={() => switchTab("stocks")}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#1d68b8] hover:underline"
                  >
                    <span>종목별 전체 통계 보기</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-semibold">순위</th>
                        <th className="px-3 py-2 font-semibold">코드</th>
                        <th className="px-3 py-2 font-semibold">기업명</th>
                        <th className="px-3 py-2 text-right font-semibold">
                          횟수
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {topStocks10.length === 0 ? (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-3 py-8 text-center text-slate-400"
                          >
                            다운로드된 종목이 아직 없습니다.
                          </td>
                        </tr>
                      ) : (
                        topStocks10.map((item, idx) => (
                          <tr
                            key={item.ticker}
                            onClick={() => setSelectedTicker(item.ticker)}
                            className="cursor-pointer hover:bg-[#f5f9fe]"
                          >
                            <td className="px-3 py-2 text-slate-400">
                              {idx + 1}
                            </td>
                            <td className="px-3 py-2 font-bold text-[#1d68b8]">
                              {item.ticker}
                            </td>
                            <td className="px-3 py-2 font-medium text-slate-800">
                              {item.companyName}
                            </td>
                            <td className="px-3 py-2 text-right font-semibold text-slate-800">
                              {formatCount(item.count)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white shadow-xs">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                  <h2 className="text-sm font-bold text-slate-900">
                    최근 다운로드 로그 (10건)
                  </h2>
                  <button
                    type="button"
                    onClick={() => switchTab("logs")}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#1d68b8] hover:underline"
                  >
                    <span>전체 다운로드 로그 보기</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-semibold">시각 (KST)</th>
                        <th className="px-3 py-2 font-semibold">종목명 (코드)</th>
                        <th className="px-3 py-2 text-right font-semibold">
                          기기
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {recentDownloads10.length === 0 ? (
                        <tr>
                          <td
                            colSpan={3}
                            className="px-3 py-8 text-center text-slate-400"
                          >
                            최근 다운로드 로그가 없습니다.
                          </td>
                        </tr>
                      ) : (
                        recentDownloads10.map((ev) => {
                          const badge =
                            DEVICE_LABELS[ev.deviceType] ??
                            DEVICE_LABELS.desktop;
                          return (
                            <tr
                              key={ev.id}
                              onClick={() => setSelectedTicker(ev.ticker)}
                              className="cursor-pointer hover:bg-[#f5f9fe]"
                            >
                              <td className="whitespace-nowrap px-3 py-2 text-slate-500">
                                {formatKstDateTime(ev.createdAt)}
                              </td>
                              <td className="px-3 py-2 text-slate-800">
                                <span className="font-medium">
                                  {ev.companyName}
                                </span>{" "}
                                <span className="text-[11px] text-[#1d68b8]">
                                  ({ev.ticker})
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right">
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
            </section>
          </>
        )}

        {activeTab === "stocks" && (
          <AdminStocksTab
            days={days}
            refreshNonce={refreshNonce}
            onSelectTicker={(t) => setSelectedTicker(t)}
            onUnauthorized={handleUnauthorized}
          />
        )}

        {activeTab === "logs" && (
          <AdminDownloadLogsTab
            days={days}
            refreshNonce={refreshNonce}
            tickerFilter={logsTickerFilter}
            onClearTickerFilter={() => setLogsTickerFilter(null)}
            onSelectTicker={(t) => setSelectedTicker(t)}
            onUnauthorized={handleUnauthorized}
          />
        )}
      </main>

      <AdminStockDetailDrawer
        ticker={selectedTicker}
        days={days}
        refreshNonce={refreshNonce}
        onClose={() => setSelectedTicker(null)}
        onViewLogs={handleViewLogsForTicker}
        onUnauthorized={handleUnauthorized}
      />
    </div>
  );
}
