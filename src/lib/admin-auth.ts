import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest, NextResponse } from "next/server";

export const ADMIN_SESSION_COOKIE_NAME = "kr_admin_session";
export const ADMIN_SESSION_MAX_AGE_SECONDS = 2_592_000; // 30 days

function getAdminSecret(): string | null {
  const secret = process.env.ADMIN_SECRET?.trim();
  return secret ? secret : null;
}

export function isAdminSecretConfigured(): boolean {
  return getAdminSecret() !== null;
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function verifyAdminPassword(password: string): boolean {
  const secret = getAdminSecret();
  if (!secret || !password) {
    return false;
  }
  const providedHash = sha256Digest(password);
  const expectedHash = sha256Digest(secret);
  return timingSafeEqual(providedHash, expectedHash);
}

function signSessionIssuedAt(issuedAt: number, secret: string): string {
  return createHmac("sha256", secret)
    .update(`kr-admin-v1:${issuedAt}`, "utf8")
    .digest("hex");
}

export function createAdminSessionToken(nowMs: number = Date.now()): string | null {
  const secret = getAdminSecret();
  if (!secret) {
    return null;
  }
  const issuedAt = Math.floor(nowMs / 1000);
  const sig = signSessionIssuedAt(issuedAt, secret);
  return `${issuedAt}.${sig}`;
}

export function verifyAdminSessionToken(
  token: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  const secret = getAdminSecret();
  if (!secret || !token) {
    return false;
  }

  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) {
    return false;
  }

  const issuedAtStr = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!/^\d+$/.test(issuedAtStr) || !/^[a-f0-9]+$/i.test(providedSig)) {
    return false;
  }

  const issuedAt = Number(issuedAtStr);
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) {
    return false;
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  const ageSeconds = nowSeconds - issuedAt;
  if (ageSeconds < -60 || ageSeconds > ADMIN_SESSION_MAX_AGE_SECONDS) {
    return false;
  }

  const expectedSig = signSessionIssuedAt(issuedAt, secret);
  const providedBuf = Buffer.from(providedSig.toLowerCase(), "utf8");
  const expectedBuf = Buffer.from(expectedSig.toLowerCase(), "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

function readCookieFromHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  const prefix = `${name}=`;
  for (const segment of cookieHeader.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed.startsWith(prefix)) {
      continue;
    }
    const rawValue = trimmed.slice(prefix.length);
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return null;
    }
  }
  return null;
}

export function isAdminRequest(request: Request | NextRequest): boolean {
  if (!getAdminSecret()) {
    return false;
  }

  let token: string | undefined;
  if ("cookies" in request && typeof request.cookies?.get === "function") {
    token = request.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value;
  }
  if (!token) {
    token = readCookieFromHeader(
      request.headers.get("cookie"),
      ADMIN_SESSION_COOKIE_NAME
    ) ?? undefined;
  }

  return verifyAdminSessionToken(token);
}

export async function isAdminFromServerCookies(): Promise<boolean> {
  if (!getAdminSecret()) {
    return false;
  }
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_SESSION_COOKIE_NAME)?.value;
  return verifyAdminSessionToken(token);
}

export function attachAdminSessionCookie(
  response: NextResponse,
  token: string
): void {
  response.cookies.set(ADMIN_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
  });
}

export function clearAdminSessionCookie(response: NextResponse): void {
  response.cookies.set(ADMIN_SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
