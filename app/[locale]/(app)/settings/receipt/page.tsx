import { requirePermission } from "@/lib/access/page-guard";
import { restaurantOn } from "@/lib/restaurant/restaurant-switch";
import { ReceiptSettingsContent } from "./receipt-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Settings → Receipt. Whether the restaurant is on is read here: the settings form holds only the sections its reader
 * may open, and `settings.receipt` does not open Settings → Restaurant.
 */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.receipt");
  return <ReceiptSettingsContent restaurantOn={await restaurantOn()} />;
}
