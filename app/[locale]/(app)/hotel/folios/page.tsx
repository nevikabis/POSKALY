import { setRequestLocale } from "next-intl/server";
import { HOTEL_PAGE_KEYS, HotelRoute } from "@/components/hotel/hotel-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT H2 Hotel (D-784): Hotel → Folios: the guests', groups' and companies' folios; charges, transfers, the final bill, the settlement. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_PAGE_KEYS.folios);
  return <HotelRoute session={session} section="folios" />;
}
