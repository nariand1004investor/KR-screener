export interface MetricPoint {
  year: string;
  value: number;
}

export type RevenuePoint = MetricPoint;

export type FsType = "CFS" | "OFS";

export interface StockItem {
  rank: number;
  ticker: string;
  corpCode: string;
  company: string;
  market: "KOSPI" | "KOSDAQ" | string;
  fsType: FsType | null;
  isFinancial: boolean;
  financialCategory?: string | null;
  marketCap: number;
  price: number | null;
  per?: number | null;
  pbr?: number | null;
  roe?: number | null;
  dividendYield?: number | null;
  operatingMargin?: number | null;
  netMargin?: number | null;
  revenueGrowthYoY?: number | null;
  sector: string;
  industry: string;
  latestYear?: number | null;
  latestRevenue: number | null;
  revenueHistory: MetricPoint[];
  latestNetIncome: number | null;
  netIncomeHistory: MetricPoint[];
  latestNetIncomeControlling?: number | null;
  latestTotalAssets: number | null;
  assetsHistory: MetricPoint[];
  latestTotalLiabilities: number | null;
  liabilitiesHistory: MetricPoint[];
  latestTotalEquity?: number | null;
  latestControllingEquity?: number | null;
  latestDividendsPaid?: number | null;
  dividendsHistory?: MetricPoint[];
  isBalanced?: boolean | null;
}

export interface ScreenerData {
  updatedAt: string;
  tradeDate?: string | null;
  currency?: string;
  amountUnit?: string;
  fxUpdatedAt?: string | null;
  fxRates?: Record<string, number>;
  totalCount: number;
  stocks: StockItem[];
}

export interface CompanyDescriptionsData {
  updatedAt: string;
  totalCount: number;
  descriptions: Record<string, string>;
}

export interface PriceHistoryPoint {
  date: string; // "YYYY-MM"
  close: number;
}

export interface PriceHistoryData {
  ticker: string;
  points: PriceHistoryPoint[];
  startDate: string;
  endDate: string;
  startPrice: number;
  endPrice: number;
  highPrice: number;
  highDate: string;
  lowPrice: number;
  lowDate: string;
  changePct: number;
  cagrPct: number | null;
}
