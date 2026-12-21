import { setRequestLocale } from "next-intl/server";
import { HOTEL_CHANNEL_PAGE_KEYS, HotelChannelsRoute } from "@/components/hotel-channels/channels-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 3 Lane H4 (D-788): Hotel → Channel managers: connections, keys, the webhook address and mappings. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_CHANNEL_PAGE_KEYS.channels);
  return <HotelChannelsRoute session={session} section="channels" />;
}
