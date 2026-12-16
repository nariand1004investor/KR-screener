export type StatsRangeKey = "7" | "30" | "90" | "all";

export type DeviceType = "desktop" | "mobile" | "inapp";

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
