import { setRequestLocale } from "next-intl/server";
import { HOTEL_PAGE_KEYS, HotelRoute } from "@/components/hotel/hotel-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

export default async function HotelToday({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_PAGE_KEYS.dashboard);
  return <HotelRoute session={session} section="dashboard" />;
}
