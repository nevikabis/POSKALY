import type { HotelPageSession } from "@/lib/hotel/hotel-page-session";
import { hasPermission } from "@/lib/access/permissions";
import { HotelChannelsPage } from "./channels-page";
import type { ChannelSection } from "./channel-view";

/** The keys that open each page (the server answers with the same keys). */
export const HOTEL_CHANNEL_PAGE_KEYS: Readonly<Record<ChannelSection, string[]>> = {
  agents: ["hotel.agents", "hotel.view", "hotel.reserve", "hotel.setup"],
  channels: ["hotel.channels"],
  reviews: ["hotel.channels"],
  reconciliation: ["hotel.channels"],
};

/**
 * BT Wave 3 Lane H4 (D-788): an agents or channels page on the server, once the page has proved its keys (HOTEL_CHANNEL_PAGE_KEYS):
 * their branches and what they may do. The type-only feature `hotel.pms` gates every `/hotel` address (PAGE_FEATURES `hotel`).
 */
export function HotelChannelsRoute({ session, section }: { session: HotelPageSession; section: ChannelSection }) {
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return <HotelChannelsPage section={section} branches={session.shell.branches ?? []} workingBranchId={session.shell.workingBranchId ?? null} can={{ agents: can("hotel.agents"), channels: can("hotel.channels") }} />;
}
