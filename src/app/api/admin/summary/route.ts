import { NextRequest, NextResponse } from "next/server";
import { isAdminRequest } from "@/lib/admin-auth";
import { ANALYTICS_NO_STORE_HEADERS, getKstDateString } from "@/lib/analytics";
import {
  getSupabaseAdmin,
  isSupabaseTableMissingError,
} from "@/lib/supabase-admin";
import type {
  AdminSummaryResponse,
  AnalyticsStatNumbers,
} from "@/types/analytics";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

interface DailyStatsRow {
  stat_date: string;
  unique_visitors: number | null;
  page_views: number | null;
  downloads: number | null;
}

const ZERO_NUMBERS: AnalyticsStatNumbers = {
  uniqueVisitors: 0,
  pageViews: 0,
  downloads: 0,
};

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) {
    const unauthPayload: AdminSummaryResponse = { authenticated: false };
    return NextResponse.json(unauthPayload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const payload: AdminSummaryResponse = {
      authenticated: true,
      configured: false,
      setupRequired: true,
      today: { ...ZERO_NUMBERS },
      totals: { ...ZERO_NUMBERS },
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }

  try {
    const { data, error } = await supabase
      .from("kr_daily_stats")
      .select("stat_date, unique_visitors, page_views, downloads");

    if (error) {
      const setupRequired = isSupabaseTableMissingError(error);
      const payload: AdminSummaryResponse = {
        authenticated: true,
        configured: false,
        setupRequired,
        today: { ...ZERO_NUMBERS },
        totals: { ...ZERO_NUMBERS },
      };
      return NextResponse.json(payload, {
        status: 200,
        headers: ANALYTICS_NO_STORE_HEADERS,
      });
    }

    const todayStr = getKstDateString();
    let today = { ...ZERO_NUMBERS };
    const totals = { ...ZERO_NUMBERS };

    for (const row of (data ?? []) as DailyStatsRow[]) {
      const uv = Number(row.unique_visitors ?? 0) || 0;
      const pv = Number(row.page_views ?? 0) || 0;
      const dl = Number(row.downloads ?? 0) || 0;

      totals.uniqueVisitors += uv;
      totals.pageViews += pv;
      totals.downloads += dl;

      if (row.stat_date === todayStr) {
        today = { uniqueVisitors: uv, pageViews: pv, downloads: dl };
      }
    }

    const payload: AdminSummaryResponse = {
      authenticated: true,
      configured: true,
      setupRequired: false,
      today,
      totals,
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  } catch {
    const payload: AdminSummaryResponse = {
      authenticated: true,
      configured: false,
      setupRequired: false,
      today: { ...ZERO_NUMBERS },
      totals: { ...ZERO_NUMBERS },
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: ANALYTICS_NO_STORE_HEADERS,
    });
  }
}
