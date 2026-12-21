import { setRequestLocale } from "next-intl/server";
import { HOTEL_PAGE_KEYS, HotelRoute } from "@/components/hotel/hotel-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** D-820 (POS-097): Hotel → Room map: the rooms by floor as they stand now; a room booked, checked in or out, billed or cleaned from it. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_PAGE_KEYS["room-map"]);
  return <HotelRoute session={session} section="room-map" />;
}
