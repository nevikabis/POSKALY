import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { TablesBoard } from "@/components/restaurant/tables-board";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";
import { readOrderTills } from "@/lib/restaurant/restaurant-reads";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.tables" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * CG-TB (D-464): Restaurant → Tables, a branch's tables now (`restaurant.tables`). The board reads the floor in the browser as
 * the till does and keeps it current by the branch's change counter (D6); its tiles open the till for whoever holds the till's key
 * (`pos.access`), and only show the floor to anyone else. A manager who holds the tab routes' keys too gets the branch's tills,
 * to move or cancel an order whose own till cannot finish it. The restaurant being switched on is the layout's question.
 */
export default async function TablesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "restaurant.tables");
  const { branches, branch } = await restaurantBranches(session.user, (await searchParams).branch);
  const { permissions } = session.user;
  const canOpenTill = hasPermission(permissions, "pos.access");
  const canSetUp = hasPermission(permissions, "restaurant.manage");
  // A write to a tab from no till is a manager's (`restaurant.manage`), and the tab routes ask the till's key besides.
  const orderTills = branch && canSetUp && canOpenTill ? await readOrderTills(branch.id, session.user) : null;
  return <TablesBoard key={branch?.id ?? "none"} branches={branches} branch={branch} canOpenTill={canOpenTill} canSetUp={canSetUp} orderTills={orderTills} />;
}
