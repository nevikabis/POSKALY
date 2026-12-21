"use client";

import dynamic from "next/dynamic";
import { BedDouble } from "@/components/icons/i/bed-double";
import { registerTenderSlot } from "@/components/pos/tender-slots";
import type { TenderKind } from "@/lib/settings/sections/tenders";

/**
 * BT Wave 3 Lane H6 (D-790): the `room_charge` tender's slot in the till's payment dialog (H2's module tender, D-784). The
 * dialog offers Room charge while the shop's type feature `hotel.pms` is on (take-payment-dialog.tsx), online only. Picked, it
 * shows the branch's in-house stays (`GET /api/v1/hotel/in-house`, the register's branch from `GET /api/v1/till/registers`),
 * found by room or booking number as the cashier types; choosing one names the stay (`meta.reservationId`, the reference its
 * room or number), as does a room or booking number typed exactly. The server charges only an in-house guest's open folio at
 * the sale's branch, once per sale.
 */

// BT Wave 3 merge: the panel loads when Room charge is picked, so a shop that is not a hotel carries none of it in the till's
// first load (the till's bundle budget, D-266).
const RoomChargePanel = dynamic(() => import("./room-charge-panel").then((module) => module.RoomChargePanel), { ssr: false });

registerTenderSlot("room_charge" as TenderKind, {
  icon: <BedDouble className="h-4 w-4" />,
  available: ({ isOffline }) => !isOffline,
  render: (context) => <RoomChargePanel {...context} />,
});
