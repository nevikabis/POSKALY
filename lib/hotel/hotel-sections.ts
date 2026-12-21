/**
 * BT H1 Hotel (D-781): the hotel page's tabs (`/hotel/<section>`), readable by the server routes and the page. BT H2 (D-784):
 * + the front desk and the folios, after the room calendar.
 * D-820: + the room map, beside the front desk; and its layout editor (`room-layout`: `/hotel/room-map/layout`, hotel.setup; a page of its own, not a menu entry).
 */
export const HOTEL_SECTIONS = ["dashboard", "calendar", "front-desk", "room-map", "room-layout", "folios", "reservations", "availability", "guests", "rooms", "rates", "settings"] as const;
export type HotelSection = (typeof HOTEL_SECTIONS)[number];

/** What the member may do on the hotel pages (the server decides again). */
export interface HotelCan {
  reserve: boolean;
  setup: boolean;
  guestIds: boolean;
  rateOverride: boolean;
  /** BT H2 (D-784): check in and out, move rooms; charge and settle folios; take and give back deposits. */
  frontDesk: boolean;
  folio: boolean;
  deposits: boolean;
  agents: boolean;
  cashWithoutDrawer: boolean;
  billCorrections: boolean;
  tax: boolean;
  /** D-820: set a room's cleaning state (beside hotel.reserve and hotel.setup, which may too). */
  housekeeping: boolean;
}

/** D-820: whoever reads the front desk and the room map. */
export const FRONT_DESK_READERS = ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] as const;

/** D-820: what a member holding these keys may do (the hotel pages and the hotel's till read it alike). */
export function hotelCanOf(can: (key: string) => boolean): HotelCan {
  return {
    reserve: can("hotel.reserve"),
    setup: can("hotel.setup"),
    guestIds: can("hotel.guest_ids"),
    rateOverride: can("hotel.rate_override"),
    frontDesk: can("hotel.front_desk"),
    folio: can("hotel.folio"),
    deposits: can("hotel.deposits"),
    agents: can("hotel.agents"),
    cashWithoutDrawer: can("hotel.cash_without_drawer"),
    billCorrections: can("hotel.bill_corrections"),
    tax: can("settings.tax"),
    housekeeping: can("hotel.housekeeping"),
  };
}

export interface HotelBranch {
  id: string;
  name: string;
}
