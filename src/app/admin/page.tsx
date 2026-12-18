import type { Metadata } from "next";
import AdminDashboardClient from "@/components/AdminDashboardClient";
import {
  isAdminFromServerCookies,
  isAdminSecretConfigured,
} from "@/lib/admin-auth";
import type { AdminTabKey } from "@/types/analytics";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "운영 통계 | 국내 상장기업 스크리너",
  robots: {
    index: false,
    follow: false,
  },
};

function parseTabParam(raw: string | undefined): AdminTabKey {
  if (raw === "stocks" || raw === "logs") {
    return raw;
  }
  return "overview";
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const [initialAuthenticated, secretConfigured, resolvedSearchParams] =
    await Promise.all([
      isAdminFromServerCookies(),
      Promise.resolve(isAdminSecretConfigured()),
      searchParams,
    ]);

  const initialTab = parseTabParam(resolvedSearchParams?.tab);

  return (
    <AdminDashboardClient
      initialAuthenticated={initialAuthenticated}
      isSecretConfigured={secretConfigured}
      initialTab={initialTab}
    />
  );
}
