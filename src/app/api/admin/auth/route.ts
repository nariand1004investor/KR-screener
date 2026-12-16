import { NextRequest, NextResponse } from "next/server";
import {
  attachAdminSessionCookie,
  clearAdminSessionCookie,
  createAdminSessionToken,
  isAdminSecretConfigured,
  verifyAdminPassword,
} from "@/lib/admin-auth";
import { ANALYTICS_NO_STORE_HEADERS } from "@/lib/analytics";

export const runtime = "nodejs";
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(request: NextRequest) {
  if (!isAdminSecretConfigured()) {
    return NextResponse.json(
      { error: "관리자 시크릿(ADMIN_SECRET)이 서버에 설정되지 않았습니다." },
      { status: 503, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  let password = "";
  try {
    const body = (await request.json()) as { password?: unknown } | null;
    password = typeof body?.password === "string" ? body.password : "";
  } catch {
    return NextResponse.json(
      { error: "잘못된 요청 형식입니다." },
      { status: 400, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  if (!verifyAdminPassword(password)) {
    return NextResponse.json(
      { error: "비밀번호가 올바르지 않습니다." },
      { status: 401, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const token = createAdminSessionToken();
  if (!token) {
    return NextResponse.json(
      { error: "세션 토큰을 생성할 수 없습니다." },
      { status: 503, headers: ANALYTICS_NO_STORE_HEADERS }
    );
  }

  const response = NextResponse.json(
    { ok: true },
    { status: 200, headers: ANALYTICS_NO_STORE_HEADERS }
  );
  attachAdminSessionCookie(response, token);
  return response;
}

export async function DELETE() {
  const response = NextResponse.json(
    { ok: true },
    { status: 200, headers: ANALYTICS_NO_STORE_HEADERS }
  );
  clearAdminSessionCookie(response);
  return response;
}
