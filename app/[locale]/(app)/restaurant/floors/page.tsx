import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { FloorPlanEditor } from "@/components/restaurant/floor-plan-editor";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";
import { readFloors } from "@/lib/restaurant/restaurant-reads";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.floors" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * RST5 (D-330): Restaurant → Floor plan, a branch's floors and tables (`restaurant.manage`).
 * The editor leads to the branch's tables now (`canSeeTables`, CG-TB D-464) for whoever may open Restaurant → Tables.
 */
export default async function FloorPlanPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "restaurant.manage");
  const { branches, branch } = await restaurantBranches(session.user, (await searchParams).branch);
  const plan = branch ? await readFloors(branch.id, session.user) : null;
  return <FloorPlanEditor key={branch?.id ?? "none"} branches={branches} branch={branch} initial={plan} canSeeTables={hasPermission(session.user.permissions, "restaurant.tables")} />;
}
