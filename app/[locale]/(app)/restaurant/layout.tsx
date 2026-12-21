import type { ReactNode } from "react";
import { setRequestLocale } from "next-intl/server";
import { RestaurantOff } from "@/components/restaurant/restaurant-off";
import { requireSession } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { restaurantOn } from "@/lib/restaurant/restaurant-switch";
import { notFound } from "next/navigation";
import { hasFeature } from "@/lib/business-type";

/**
 * RST5 (D-330): the restaurant's pages are a restaurant's. While Settings → Restaurant is off, every page under
 * `/restaurant` answers a plain "switched off" page (UI spec S3) instead of its own, above the pages' loading skeletons;
 * each page still asks its own key once the restaurant is on.
 */
export default async function RestaurantLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  // A restaurant-type shop's alone (restaurant, cafe, quick service, catering); any other type gets a 404.
  if (!(await hasFeature("restaurant"))) notFound();
  const session = await requireSession(locale);
  if (await restaurantOn()) return children;
  return <RestaurantOff canSwitchOn={hasPermission(session.user.permissions, "settings.restaurant")} />;
}
