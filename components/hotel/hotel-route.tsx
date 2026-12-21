import { HotelPage } from "@/components/hotel/hotel-page";
import type { HotelPageSession } from "@/lib/hotel/hotel-page-session";
import { hasPermission } from "@/lib/access/permissions";
import type { HotelSection } from "@/lib/hotel/hotel-sections";

/** BT H2 (D-784): the front desk and the folios also open for their own keys. D-820: so does the room map; its layout editor is hotel.setup's alone. */
const HOTEL_READERS = ["hotel.view", "hotel.reserve", "hotel.setup"];
const HOTEL_DESK_READERS = [...HOTEL_READERS, "hotel.front_desk", "hotel.folio", "hotel.deposits"];

/** The keys that open a Hotel section (any one of them); each page proves them before it renders the section. */
export const HOTEL_PAGE_KEYS: Readonly<Record<HotelSection, string[]>> = {
  dashboard: HOTEL_READERS,
  calendar: HOTEL_READERS,
  "front-desk": HOTEL_DESK_READERS,
  "room-map": HOTEL_DESK_READERS,
  "room-layout": ["hotel.setup"],
  folios: HOTEL_DESK_READERS,
  reservations: HOTEL_READERS,
  availability: HOTEL_READERS,
  guests: HOTEL_READERS,
  rooms: HOTEL_READERS,
  rates: HOTEL_READERS,
  settings: ["hotel.setup", "settings.tax"],
};

/**
 * BT H1 Hotel (D-781): a Hotel section on the server, once its page has proved the member's keys (HOTEL_PAGE_KEYS: any of
 * hotel.view, hotel.reserve, hotel.setup; Settings needs hotel.setup): their branches and what they may do. The type-only feature
 * `hotel.pms` gates every `/hotel` address (PAGE_FEATURES `hotel`).
 */
export function HotelRoute({ session, section }: { session: HotelPageSession; section: HotelSection }) {
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return (
    <HotelPage
      section={section}
      branches={session.shell.branches ?? []}
      workingBranchId={session.shell.workingBranchId ?? null}
      can={{ reserve: can("hotel.reserve"), setup: can("hotel.setup"), guestIds: can("hotel.guest_ids"), rateOverride: can("hotel.rate_override"), frontDesk: can("hotel.front_desk"), folio: can("hotel.folio"), deposits: can("hotel.deposits"), agents: can("hotel.agents"), cashWithoutDrawer: can("hotel.cash_without_drawer"), billCorrections: can("hotel.bill_corrections"), tax: can("settings.tax"), housekeeping: can("hotel.housekeeping") }}
    />
  );
}
