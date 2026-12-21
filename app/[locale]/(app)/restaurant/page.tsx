import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { localeHref } from "@/lib/i18n/locale-routing";
import { restaurantLanding } from "@/lib/restaurant/restaurant-landing";

/**
 * `/restaurant` is the Restaurant menu's prefix, not a page: it opens the first page the person may use. While the
 * restaurant is switched off the layout answers the "switched off" page before this runs; someone with none of its pages
 * is sent to the refusal, as a page they may not open.
 */
export default async function RestaurantIndexPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const session = await requirePermission(locale, ["restaurant.manage", "restaurant.kitchen", "restaurant.tables"]);
  redirect(await localeHref(locale, restaurantLanding(session.user.permissions) ?? "/forbidden"));
}
