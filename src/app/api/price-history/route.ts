import { NextRequest, NextResponse } from "next/server";
import type { PriceHistoryData, PriceHistoryPoint } from "@/types/screener";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const maxDuration = 15;
export const dynamic = "force-dynamic";

const SUCCESS_CACHE_CONTROL =
  "public, s-maxage=21600, stale-while-revalidate=86400";
const NO_STORE_CACHE_CONTROL = "no-store";
const TICKER_REGEX = /^\d{6}$/;
const REQUEST_TIMEOUT_MS = 8_000;
const RETRY_BACKOFF_MS = 300;
const MAX_RETRIES = 1;

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "*/*",
};

class HttpUpstreamError extends Error {
  status: number;
  constructor(status: number) {
    super(`Upstream HTTP ${status}`);
    this.status = status;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchTextWithRetry(url: string): Promise<string> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    if (attempt > 0) {
      await delay(RETRY_BACKOFF_MS);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
        headers: FETCH_HEADERS,
      });

      if (!res.ok) {
        const shouldRetry = res.status === 429 || res.status >= 500;
        const err = new HttpUpstreamError(res.status);
        if (shouldRetry && attempt < MAX_RETRIES) {
          lastError = err;
          continue;
        }
        throw err;
      }

      return await res.text();
    } catch (error: unknown) {
      lastError = error;
      if (error instanceof HttpUpstreamError) {
        const shouldRetry = error.status === 429 || error.status >= 500;
        if (!shouldRetry || attempt >= MAX_RETRIES) {
          throw error;
        }
        continue;
      }
      if (attempt >= MAX_RETRIES) {
        throw error;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to fetch price history");
}

function normalizeAndSortPoints(
  entries: Iterable<{ rawDate: string; close: number }>
): PriceHistoryPoint[] {
  const byMonth = new Map<string, { rawDate: string; close: number }>();

  for (const entry of entries) {
    if (!/^\d{8}$/.test(entry.rawDate)) continue;
    if (!Number.isFinite(entry.close) || entry.close <= 0) continue;
    const ym = `${entry.rawDate.slice(0, 4)}-${entry.rawDate.slice(4, 6)}`;
    const existing = byMonth.get(ym);
    if (!existing || entry.rawDate >= existing.rawDate) {
      byMonth.set(ym, entry);
    }
  }

  return Array.from(byMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { close }]) => ({ date, close }));
}

async function fetchFromFchart(ticker: string): Promise<PriceHistoryPoint[]> {
  const url = `https://fchart.stock.naver.com/sise.nhn?symbol=${ticker}&timeframe=month&count=121&requestType=0`;
  const text = await fetchTextWithRetry(url);
  const itemRegex = /<item\s+data="([^"]+)"/gi;
  const entries: { rawDate: string; close: number }[] = [];

  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(text)) !== null) {
    const parts = match[1].split("|");
    if (parts.length < 5) continue;
    const rawDate = parts[0].trim();
    const close = Number(parts[4].trim());
    entries.push({ rawDate, close });
  }

  return normalizeAndSortPoints(entries);
}

function getKstTenYearRange(): { startTime: string; endTime: string } {
  const kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const year = kstNow.getUTCFullYear();
  const month = kstNow.getUTCMonth() + 1;
  const day = kstNow.getUTCDate();

  const startYear = year - 10;
  const clampedStartDay = month === 2 && day > 28 ? 28 : day;

  const pad2 = (n: number) => String(n).padStart(2, "0");
  return {
    startTime: `${startYear}${pad2(month)}${pad2(clampedStartDay)}`,
    endTime: `${year}${pad2(month)}${pad2(day)}`,
  };
}

async function fetchFromSiseJson(ticker: string): Promise<PriceHistoryPoint[]> {
  const { startTime, endTime } = getKstTenYearRange();
  const url = `https://api.finance.naver.com/siseJson.naver?symbol=${ticker}&requestType=1&startTime=${startTime}&endTime=${endTime}&timeframe=month`;
  const text = await fetchTextWithRetry(url);
  const rowRegex =
    /\[\s*["'](\d{8})["']\s*,\s*[^,\]]+,\s*[^,\]]+,\s*[^,\]]+,\s*([0-9.]+)\s*,/g;
  const entries: { rawDate: string; close: number }[] = [];

  let match: RegExpExecArray | null;
  while ((match = rowRegex.exec(text)) !== null) {
    entries.push({
      rawDate: match[1],
      close: Number(match[2]),
    });
  }

  return normalizeAndSortPoints(entries);
}

function buildPriceHistoryPayload(
  ticker: string,
  points: PriceHistoryPoint[]
): PriceHistoryData {
  const startPoint = points[0];
  const endPoint = points[points.length - 1];

  let highPrice = startPoint.close;
  let highDate = startPoint.date;
  let lowPrice = startPoint.close;
  let lowDate = startPoint.date;

  for (const point of points) {
    if (point.close > highPrice) {
      highPrice = point.close;
      highDate = point.date;
    }
    if (point.close < lowPrice) {
      lowPrice = point.close;
      lowDate = point.date;
    }
  }

  const startPrice = startPoint.close;
  const endPrice = endPoint.close;
  const changePct =
    startPrice > 0
      ? Number((((endPrice - startPrice) / startPrice) * 100).toFixed(2))
      : 0;

  const [startYear, startMonth] = startPoint.date.split("-").map(Number);
  const [endYear, endMonth] = endPoint.date.split("-").map(Number);
  const monthsElapsed = (endYear - startYear) * 12 + (endMonth - startMonth);

  let cagrPct: number | null = null;
  if (monthsElapsed >= 12 && startPrice > 0 && endPrice > 0) {
    const years = monthsElapsed / 12;
    cagrPct = Number(
      ((Math.pow(endPrice / startPrice, 1 / years) - 1) * 100).toFixed(2)
    );
  }

  return {
    ticker,
    points,
    startDate: startPoint.date,
    endDate: endPoint.date,
    startPrice,
    endPrice,
    highPrice,
    highDate,
    lowPrice,
    lowDate,
    changePct,
    cagrPct,
  };
}

export async function GET(request: NextRequest) {
  const ticker = request.nextUrl.searchParams.get("ticker")?.trim() ?? "";
  if (!TICKER_REGEX.test(ticker)) {
    return NextResponse.json(
      { error: "유효한 6자리 종목코드가 필요합니다." },
      {
        status: 400,
        headers: { "Cache-Control": NO_STORE_CACHE_CONTROL },
      }
    );
  }

  let primaryFailed = false;
  let fallbackFailed = false;
  let points: PriceHistoryPoint[] = [];

  try {
    points = await fetchFromFchart(ticker);
  } catch {
    primaryFailed = true;
  }

  if (points.length === 0) {
    try {
      points = await fetchFromSiseJson(ticker);
    } catch {
      fallbackFailed = true;
    }
  }

  if (points.length === 0) {
    if (primaryFailed && fallbackFailed) {
      return NextResponse.json(
        { error: "주가 이력 조회에 실패했습니다. 잠시 후 다시 시도해 주세요." },
        {
          status: 502,
          headers: { "Cache-Control": NO_STORE_CACHE_CONTROL },
        }
      );
    }

    return NextResponse.json(
      { error: "주가 이력 데이터를 찾을 수 없습니다." },
      {
        status: 404,
        headers: { "Cache-Control": NO_STORE_CACHE_CONTROL },
      }
    );
  }

  const payload = buildPriceHistoryPayload(ticker, points);
  return NextResponse.json(payload, {
    status: 200,
    headers: { "Cache-Control": SUCCESS_CACHE_CONTROL },
  });
}
