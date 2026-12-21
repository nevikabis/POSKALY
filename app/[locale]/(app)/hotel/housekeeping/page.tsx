import { setRequestLocale } from "next-intl/server";
import { HOTEL_OPS_PAGE_KEYS, HotelOpsRoute } from "@/components/hotel-ops/hotel-ops-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 2 Lane H3 (D-785): Hotel → Housekeeping: the board by floor and its tasks. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_OPS_PAGE_KEYS.housekeeping);
  return <HotelOpsRoute session={session} section="housekeeping" />;
}
