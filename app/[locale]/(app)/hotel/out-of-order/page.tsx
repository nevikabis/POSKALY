import { setRequestLocale } from "next-intl/server";
import { HOTEL_OPS_PAGE_KEYS, HotelOpsRoute } from "@/components/hotel-ops/hotel-ops-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 2 Lane H3 (D-785): Hotel → Rooms out of order (by hand or by maintenance) and a room's equipment. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_OPS_PAGE_KEYS["out-of-order"]);
  return <HotelOpsRoute session={session} section="out-of-order" />;
}
