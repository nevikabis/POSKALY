import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { hasFeature } from "@/lib/business-type";
import { hasPermission } from "@/lib/access/permissions";
import { RestaurantSettingsContent } from "./restaurant-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Settings → Restaurant. `settings.restaurant` changes it; a manager (`restaurant.manage`) reads it with the set-up
 * checklist and cannot change it (the settings API refuses the save too).
 */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  // A restaurant-type shop's alone (restaurant, cafe, quick service, catering).
  if (!(await hasFeature("restaurant"))) notFound();
  const session = await requirePermission(locale, ["settings.restaurant", "restaurant.manage"]);
  return <RestaurantSettingsContent readOnly={!hasPermission(session.user.permissions, "settings.restaurant")} />;
}
