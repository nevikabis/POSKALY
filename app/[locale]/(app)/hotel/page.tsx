import { redirect } from "next/navigation";
import { HOTEL_PAGE_KEYS } from "@/components/hotel/hotel-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT H1 Hotel (D-781): the bare /hotel opens the Today. BT port wave 9: a hotel's alone (`hotel.pms`, else 404). */
export default async function HotelIndex({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, HOTEL_PAGE_KEYS.dashboard);
  redirect(await localeHref(locale, "/hotel/dashboard"));
}
