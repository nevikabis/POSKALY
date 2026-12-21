import { setRequestLocale } from "next-intl/server";
import { HOTEL_CHANNEL_PAGE_KEYS, HotelChannelsRoute } from "@/components/hotel-channels/channels-route";
import { hotelPageSession as requirePermission } from "@/lib/hotel/hotel-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 3 Lane H4 (D-788): Hotel → Travel agents: agents, companies and OTAs, their commission and statement. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, HOTEL_CHANNEL_PAGE_KEYS.agents);
  return <HotelChannelsRoute session={session} section="agents" />;
}
