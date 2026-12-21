import { setRequestLocale } from "next-intl/server";
import { HOTEL_PAGE_KEYS, HotelRoute } from "@/components/hotel/hotel-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT H2 Hotel (D-784): Hotel → Front desk: arrivals, departures and in-house guests; a stay's check-in, deposit, move and check-out. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_PAGE_KEYS["front-desk"]);
  return <HotelRoute session={session} section="front-desk" />;
}
