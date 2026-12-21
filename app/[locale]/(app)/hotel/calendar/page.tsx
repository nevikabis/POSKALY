import { setRequestLocale } from "next-intl/server";
import { HOTEL_PAGE_KEYS, HotelRoute } from "@/components/hotel/hotel-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT H1 Hotel (D-781): Hotel → Room calendar: rooms × dates, each night's booking. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_PAGE_KEYS.calendar);
  return <HotelRoute session={session} section="calendar" />;
}
