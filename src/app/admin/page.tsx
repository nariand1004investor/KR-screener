import type { Metadata } from "next";
import AdminDashboardClient from "@/components/AdminDashboardClient";
import {
  isAdminFromServerCookies,
  isAdminSecretConfigured,
} from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "운영 통계 | 국내 상장기업 스크리너",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AdminPage() {
  const [initialAuthenticated, secretConfigured] = await Promise.all([
    isAdminFromServerCookies(),
    Promise.resolve(isAdminSecretConfigured()),
  ]);

  return (
    <AdminDashboardClient
      initialAuthenticated={initialAuthenticated}
      isSecretConfigured={secretConfigured}
    />
  );
}
