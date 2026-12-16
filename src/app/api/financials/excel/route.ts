import { NextRequest, NextResponse } from "next/server";
import { recordDownloadSafely } from "@/lib/analytics";
import { getCachedFinancials } from "@/lib/dart/cached-financials";
import { DartApiError, getApiKey } from "@/lib/dart/client";
import type { ExcelUnit, FsMode, YearOrder } from "@/lib/dart/types";
import {
  buildExcelFilename,
  buildFinancialsWorkbook,
} from "@/lib/excel/builder";
import {
  buildQuotaHeaders,
  consumeDownloadQuota,
  getDownloadQuota,
  NO_STORE_CACHE_CONTROL,
} from "@/lib/rate-limit/download-quota";

export const runtime = "nodejs";
export const maxDuration = 60;
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const VALID_FS_MODES = new Set<FsMode>(["AUTO", "CFS", "OFS"]);
const VALID_UNITS = new Set<number>([1, 1000000, 100000000]);
const VALID_ORDERS = new Set<YearOrder>(["asc", "desc"]);

const NO_STORE_HEADERS = {
  "Cache-Control": NO_STORE_CACHE_CONTROL,
  Pragma: "no-cache",
  Expires: "0",
};

function buildAsciiFallbackFilename(ticker: string, corpCode: string): string {
  const safeToken = (ticker || corpCode)
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 20);
  const token = safeToken || corpCode;
  return `KR_${token}_10Y_financials.xlsx`;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const corpCode = (searchParams.get("corpCode") ?? "").trim();
    const ticker = (searchParams.get("ticker") ?? "").trim().slice(0, 20);
    const company = (searchParams.get("company") ?? "").trim().slice(0, 100);
    const fsModeRaw = (
      searchParams.get("fsDiv") ??
      searchParams.get("fsMode") ??
      "AUTO"
    )
      .trim()
      .toUpperCase();
    const unitRaw = Number(searchParams.get("unit") ?? "100000000");
    const orderRaw = (searchParams.get("order") ?? "asc").trim().toLowerCase();

    if (!/^\d{8}$/.test(corpCode)) {
      return NextResponse.json(
        { error: "고유번호(corpCode)는 8자리 숫자여야 합니다." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (!VALID_FS_MODES.has(fsModeRaw as FsMode)) {
      return NextResponse.json(
        {
          error:
            "재무제표 구분(fsDiv/fsMode)은 AUTO, CFS, OFS 중 하나여야 합니다.",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (!VALID_UNITS.has(unitRaw)) {
      return NextResponse.json(
        {
          error:
            "금액 단위(unit)는 1, 1000000, 100000000 중 하나여야 합니다.",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (!VALID_ORDERS.has(orderRaw as YearOrder)) {
      return NextResponse.json(
        { error: "정렬 순서(order)는 asc 또는 desc여야 합니다." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const quota = await getDownloadQuota(request);
    if (!quota.allowed) {
      return NextResponse.json(
        {
          error:
            "오늘 다운로드 한도(30회)를 모두 사용했습니다. 내일(KST 00:00) 초기화됩니다.",
          limit: quota.limit,
          used: Math.min(quota.used, quota.limit),
          remaining: 0,
          resetAt: quota.resetAt,
        },
        {
          status: 429,
          headers: buildQuotaHeaders(quota),
        }
      );
    }

    getApiKey();

    const result = await getCachedFinancials(corpCode, fsModeRaw as FsMode, {
      corp_name: company || undefined,
      stock_code: ticker || undefined,
    });
    const buffer = await buildFinancialsWorkbook(result, {
      unit: unitRaw as ExcelUnit,
      order: orderRaw as YearOrder,
    });

    const consumedQuota = await consumeDownloadQuota(request);
    await recordDownloadSafely(request, {
      ticker: result.corp.stock_code || ticker || corpCode,
      corpCode,
      companyName: result.corp.corp_name || company || ticker || corpCode,
    });
    const koreanFilename = buildExcelFilename(result);
    const encodedFilename = encodeURIComponent(koreanFilename);
    const asciiFallbackFilename = buildAsciiFallbackFilename(ticker, corpCode);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${asciiFallbackFilename}"; filename*=UTF-8''${encodedFilename}`,
        "X-Content-Type-Options": "nosniff",
        "X-File-Name": encodedFilename,
        ...buildQuotaHeaders(consumedQuota),
      },
    });
  } catch (error) {
    if (error instanceof DartApiError) {
      return NextResponse.json(
        { error: error.userMessage, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }

    const message =
      error instanceof Error
        ? error.message
        : "엑셀 파일 생성 중 알 수 없는 오류가 발생했습니다.";
    return NextResponse.json(
      { error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
