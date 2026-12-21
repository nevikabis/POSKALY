import { setRequestLocale } from "next-intl/server";
import { HOTEL_OPS_PAGE_KEYS, HotelOpsRoute } from "@/components/hotel-ops/hotel-ops-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 2 Lane H3 (D-785): Hotel → Lost and found: items found, their custody, handed back or let go. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_OPS_PAGE_KEYS["lost-found"]);
  return <HotelOpsRoute session={session} section="lost-found" />;
}
