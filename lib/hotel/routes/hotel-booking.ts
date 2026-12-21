import {
  bookingPeopleContract,
  bookingSlipContract,
  guestDuplicatesContract,
  guestMergeContract,
  HOTEL_BOOKING_CONTRACTS,
  reservationAgentContract,
  reservationSettlementContract,
  settlementCollectContract,
  settlementRefundByHandContract,
  settlementRetryContract,
  settlementsPendingContract,
  stayPolicyGetContract,
  stayPolicySaveContract,
} from "@/lib/hotel/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { hotelDeskActorOf } from "./hotel";
import { findBookingPeople } from "@/lib/hotel/guests/booking-people";
import { guestDuplicates, mergeGuests } from "@/lib/hotel/guests/guests";
import { collectDue, pendingSettlements, refundByHand, retrySettlement, settlementOfBooking } from "@/lib/hotel/money/cancel-refund";
import { bookingSlip } from "@/lib/hotel/reservations/booking-slip";
import { setReservationAgent } from "@/lib/hotel/reservations/reservations";
import { saveStayPolicy, stayPolicyFor } from "@/lib/hotel/reservations/stay-policy";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";

import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * HC lane C (D-812; packages/contracts/src/routes/hotel-booking.ts): the booking form's search, a booking's agent, slip and
 * settlement, the cancellation and no-show policy, the refund-pending and to-collect list, old duplicate guests and their
 * merge, under the type-only feature `hotel.pms`. Each route calls a core service with the till's actor (a member at a
 * browser or a cashier on a paired till: its viewer, the sale path's actor, the audit context). HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;


export default defineModule({
  name: "hotel-booking",
  contracts: HOTEL_BOOKING_CONTRACTS,
  register(app) {
    registerContractRoute(app, bookingPeopleContract, async ({ request, query }) => respond(await findBookingPeople(query, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, reservationAgentContract, async ({ request, params, body }) => respond(await setReservationAgent(params.id, body, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, bookingSlipContract, async ({ request, params }) => respond(await bookingSlip(params.id, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, stayPolicyGetContract, async ({ request }) => respond(await stayPolicyFor((await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, stayPolicySaveContract, async ({ request, body }) => respond(await saveStayPolicy(body, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, reservationSettlementContract, async ({ request, params }) => respond({ settlement: await settlementOfBooking(params.id, await hotelDeskActorOf(request)) }, NO_STORE));
    registerContractRoute(app, settlementsPendingContract, async ({ request, query }) => respond({ settlements: await pendingSettlements(query, await hotelDeskActorOf(request)) }, NO_STORE));
    registerContractRoute(app, settlementRetryContract, async ({ request, params, body }) => respond(await retrySettlement(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, settlementRefundByHandContract, async ({ request, params, body }) => respond(await refundByHand(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, settlementCollectContract, async ({ request, params, body }) => respond(await collectDue(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, guestDuplicatesContract, async ({ request }) => respond({ groups: await guestDuplicates((await hotelDeskActorOf(request)).viewer) }, NO_STORE));
    registerContractRoute(app, guestMergeContract, async ({ request, params, body }) => respond(await mergeGuests({ keepId: params.id, mergeId: body.mergeId }, await hotelDeskActorOf(request)), NO_STORE));
  },
});
