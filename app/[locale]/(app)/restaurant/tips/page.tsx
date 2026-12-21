import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { TipsReportContent } from "@/components/restaurant/tips-report-content";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.tips" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/** rst-t3 (Posmic RST15, D-351): Restaurant → Tips report, each person's tips earned, paid out and owed (`restaurant.manage` or `reports.sales`). */
export default async function TipsReportPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["restaurant.manage", "reports.sales"]);
  const { branches, branch } = await restaurantBranches(session.user, (await searchParams).branch);
  const canPayOut = hasPermission(session.user.permissions, "restaurant.manage");
  return <TipsReportContent key={branch?.id ?? "none"} branches={branches} branch={branch} canPayOut={canPayOut} />;
}
