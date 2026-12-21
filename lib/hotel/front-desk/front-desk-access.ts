import type { AuditContext } from "../../audit";
import type { SaleActor } from "../../sales/create-sale";
import { HOTEL_KEYS, isId, requireHotel, type HotelKey, type HotelViewer } from "../hotel-access";

/**
 * BT H2 Hotel (D-784): the front desk's and the folio's keys (the `hotel` group, config/permissions.config.ts) and who acts.
 *
 *   hotel.front_desk  the arrivals, departures and in-house boards; check-in (registration, keys, early charge), a room move
 *                     during the stay, check-out (late charge, keys retired, the room vacant and dirty). Needs hotel.reserve
 *                     (a check-in and a move change the booking; the room's status is set through H1's setRoomState).
 *   hotel.folio       a folio's charges, reversals and transfers, company and group folios, the final bill (a sale: needs
 *                     sales.create) and its settlement.
 *   hotel.deposits    take a guest's security deposit, refund it, keep part of it for damages.
 *
 * The keys sit here, beside H1's (hotel-access.ts), so the two Hotel lanes of wave 2 each keep their own file.
 */
export const FRONT_DESK_KEYS = {
  frontDesk: "hotel.front_desk",
  folio: "hotel.folio",
  deposits: "hotel.deposits",
} as const;
export type FrontDeskKey = (typeof FRONT_DESK_KEYS)[keyof typeof FRONT_DESK_KEYS];

/** Whoever reads the front desk, folios and deposits. */
export const FRONT_DESK_READERS = [HOTEL_KEYS.view, HOTEL_KEYS.reserve, HOTEL_KEYS.setup, FRONT_DESK_KEYS.frontDesk, FRONT_DESK_KEYS.folio, FRONT_DESK_KEYS.deposits] as const;

/** 403 unless the viewer holds one of the keys (H1's keys and these alike). */
export function requireDesk(viewer: Pick<HotelViewer, "permissions">, keys: FrontDeskKey | HotelKey | ReadonlyArray<FrontDeskKey | HotelKey>, words?: string): void {
  requireHotel(viewer, keys as HotelKey | readonly HotelKey[], words);
}

/**
 * Who acts at the desk: the member's viewer (id, keys, branches), the sale path's actor (a final bill is a sale) and the audit
 * context. The API builds it from the till actor (a member at a browser or a cashier on a paired till).
 */
export interface HotelActor {
  viewer: HotelViewer;
  sale: SaleActor;
  audit: AuditContext;
}

export const actorIdOf = (viewer: Pick<HotelViewer, "userId">): string | null => (isId(viewer.userId) ? viewer.userId.toLowerCase() : null);
