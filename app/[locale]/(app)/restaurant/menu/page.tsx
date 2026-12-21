import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { MenuAvailabilityContent } from "@/components/restaurant/menu-availability-content";
import { requirePermission } from "@/lib/access/page-guard";
import { kitchenClockAt } from "@/lib/restaurant/kitchen";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.menuPage" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * CG-08 (D-460): Restaurant → Menu availability, a branch's items sold out today (Clear, Mark sold out: the kitchen or a
 * manager). The layout above answers the switched-off page while Settings → Restaurant is off. The list reads itself
 * from the sold-out routes, so it follows the branch's change counter without a reload.
 */
export default async function MenuAvailabilityPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["restaurant.manage", "restaurant.kitchen"]);
  const { branches, branch } = await restaurantBranches(session.user, (await searchParams).branch);
  // Times are the branch's own: a manager reading the list from another zone sees the kitchen's clock.
  const timeZone = branch ? (await kitchenClockAt(branch.id)).timeZone : "UTC";
  return <MenuAvailabilityContent key={branch?.id ?? "none"} branches={branches} branch={branch} timeZone={timeZone} />;
}
