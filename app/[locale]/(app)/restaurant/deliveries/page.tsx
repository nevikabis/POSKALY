import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { DeliveriesBoard } from "@/components/restaurant/deliveries/deliveries-board";
import { requirePermission } from "@/lib/access/page-guard";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.deliveries" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * rst-t4 (posmic CG-35, D-469): Restaurant → Deliveries, a branch's delivery orders and pickups taken ahead
 * (`restaurant.tables`). The board reads them in the browser and again every few seconds. The restaurant being
 * switched on (and the shop a restaurant) is the layout's question.
 */
export default async function DeliveriesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "restaurant.tables");
  const { branches, branch } = await restaurantBranches(session.user, (await searchParams).branch);
  return <DeliveriesBoard key={branch?.id ?? "none"} branches={branches} branch={branch} />;
}
