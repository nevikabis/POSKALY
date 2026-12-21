import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { KitchenStationsContent } from "@/components/restaurant/kitchen-stations-content";
import { requirePermission } from "@/lib/access/page-guard";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";
import { readStations } from "@/lib/restaurant/restaurant-reads";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.stations" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/** RST5 (D-330): Restaurant → Kitchen stations, a branch's stations and what each makes (`restaurant.manage`). */
export default async function KitchenStationsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "restaurant.manage");
  const { branches, branch } = await restaurantBranches(session.user, (await searchParams).branch);
  const reads = branch ? await readStations(branch.id, session.user) : null;
  return <KitchenStationsContent key={branch?.id ?? "none"} branches={branches} branch={branch} reads={reads} />;
}
