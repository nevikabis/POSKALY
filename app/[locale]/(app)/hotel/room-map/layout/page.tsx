import { setRequestLocale } from "next-intl/server";
import { HOTEL_PAGE_KEYS, HotelRoute } from "@/components/hotel/hotel-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** D-820 (POS-097): Hotel → Room map → Edit layout: the rooms placed on their floors' grids (hotel.setup). The address is fixed: the hotel's set-up links to it. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_PAGE_KEYS["room-layout"]);
  return <HotelRoute session={session} section="room-layout" />;
}
