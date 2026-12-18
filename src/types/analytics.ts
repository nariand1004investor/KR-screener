export type StatsRangeKey = "1" | "7" | "30" | "90" | "all";

export type AdminTabKey = "overview" | "stocks" | "logs";

export type DeviceType = "desktop" | "mobile" | "inapp";

export interface DeviceCounts {
  desktop: number;
  mobile: number;
  inapp: number;
}

export type StockSortKey =
  | "downloads"
  | "unique"
  | "activeDays"
  | "delta"
  | "recent"
  | "name";

export type SortDir = "desc" | "asc";

export type TrendStatus = "new" | "up" | "down" | "flat" | "na";

export interface AdminDateRangeInfo {
  startDate: string | null;
  endDate: string | null;
  prevStartDate: string | null;
  prevEndDate: string | null;
}

export interface DailyStatPoint {
  date: string; // YYYY-MM-DD (KST)
  uniqueVisitors: number;
  pageViews: number;
  downloads: number;
}

export interface AnalyticsStatNumbers {
  uniqueVisitors: number;
  pageViews: number;
  downloads: number;
}

export interface AdminSummaryResponse {
  authenticated: boolean;
  configured?: boolean;
  setupRequired?: boolean;
  today?: AnalyticsStatNumbers;
  totals?: AnalyticsStatNumbers;
}

export interface TopDownloadedStock {
  ticker: string;
  companyName: string;
  count: number;
}

export interface RecentDownloadEvent {
  id: number;
  createdAt: string;
  statDate: string;
  ticker: string;
  companyName: string;
  deviceType: DeviceType;
}

export interface AdminStatsResponse {
  configured: boolean;
  setupRequired: boolean;
  days: StatsRangeKey;
  message?: string;
  today?: {
    date: string;
    uniqueVisitors: number;
    pageViews: number;
    downloads: number;
  };
  totals?: {
    uniqueVisitors: number;
    pageViews: number;
    downloads: number;
    trackingSince: string | null;
  };
  daily?: DailyStatPoint[];
  topStocks?: TopDownloadedStock[];
  recentDownloads?: RecentDownloadEvent[];
}

export interface AdminStockStatsItem {
  rank: number;
  ticker: string;
  companyName: string;
  corpCode: string | null;
  downloads: number;
  dailyUniqueDownloaders: number;
  activeDays: number;
  desktopCount: number;
  mobileCount: number;
  inappCount: number;
  firstDownloadedAt: string;
  lastDownloadedAt: string;
  prevDownloads: number;
  sharePct: number;
  avgPerDailyUnique: number;
  deltaDownloads: number | null;
  trendStatus: TrendStatus;
}

export interface AdminStocksSummary {
  totalDownloads: number;
  uniqueTickers: number;
  totalDailyUniqueDownloaders: number;
  deviceTotals: DeviceCounts;
  prevTotalDownloads: number | null;
  topStock: {
    ticker: string;
    companyName: string;
    downloads: number;
    sharePct: number;
  } | null;
}

export interface AdminStocksResponse {
  configured: boolean;
  setupRequired?: boolean;
  rpcMode: boolean;
  days: StatsRangeKey;
  range: AdminDateRangeInfo;
  message?: string;
  summary: AdminStocksSummary;
  topChart: AdminStockStatsItem[];
  totalFiltered: number;
  page: number;
  pageSize: number;
  items: AdminStockStatsItem[];
}

export interface StockDailyDownloadPoint {
  date: string;
  downloads: number;
}

export interface StockRecentDownloadEvent {
  id: number;
  createdAt: string;
  statDate: string;
  deviceType: DeviceType;
}

export interface AdminStockDetailResponse {
  configured: boolean;
  setupRequired?: boolean;
  days: StatsRangeKey;
  range: AdminDateRangeInfo;
  message?: string;
  ticker: string;
  companyName: string;
  corpCode: string | null;
  downloads: number;
  dailyUniqueDownloaders: number;
  activeDays: number;
  sharePct: number;
  firstDownloadedAt: string | null;
  lastDownloadedAt: string | null;
  deviceTotals: DeviceCounts;
  dailySeries: StockDailyDownloadPoint[];
  recentEvents: StockRecentDownloadEvent[];
}

export interface AdminDownloadLogItem {
  id: number;
  createdAt: string;
  statDate: string;
  ticker: string;
  companyName: string;
  corpCode: string | null;
  deviceType: DeviceType;
}

export interface AdminDownloadsResponse {
  configured: boolean;
  setupRequired?: boolean;
  days: StatsRangeKey;
  message?: string;
  totalCount: number;
  page: number;
  pageSize: number;
  deviceCounts: DeviceCounts;
  items: AdminDownloadLogItem[];
}
