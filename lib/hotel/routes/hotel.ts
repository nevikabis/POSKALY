import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  depositKeepContract,
  depositRefundContract,
  depositsFindContract,
  deskPayWaysContract,
  depositTakeContract,
  folioBillContract,
  folioChargeContract,
  folioGetContract,
  folioOpenContract,
  folioReverseContract,
  foliosFindContract,
  folioSettleContract,
  folioTransferContract,
  frontDeskBoardContract,
  // D-871 (POS-167), hotel port T4: a guest's papers.
  guestDocumentAddContract,
  guestDocumentChangeContract,
  guestDocumentFileContract,
  guestDocumentLinkContract,
  guestDocumentRemoveContract,
  guestDocumentsFindContract,
  guestCreateContract,
  guestGetContract,
  guestStatusContract,
  guestsFindContract,
  guestUpdateContract,
  HOTEL_CONTRACTS,
  hotelAvailabilityContract,
  hotelCalendarContract,
  hotelQuoteContract,
  hotelSettingsGetContract,
  hotelSettingsSaveContract,
  inHouseContract,
  nightAuditContract,
  ratePlanCreateContract,
  ratePlansFindContract,
  ratePlanStatusContract,
  ratePlanUpdateContract,
  reservationAddRoomContract,
  reservationAmendContract,
  reservationAssignRoomContract,
  reservationCancelContract,
  reservationCancelRoomContract,
  reservationConfirmContract,
  reservationCreateContract,
  reservationGetContract,
  reservationGuestsContract,
  reservationNoShowContract,
  reservationsFindContract,
  roomCreateContract,
  roomMapGetContract,
  roomMapLayoutContract,
  roomsFindContract,
  roomStateContract,
  roomStatusContract,
  roomTypeCreateContract,
  roomTypesFindContract,
  roomTypeStatusContract,
  roomTypeUpdateContract,
  roomUpdateContract,
  stayCheckInContract,
  stayCheckOutContract,
  stayGetContract,
  stayMoveRoomContract,
  stayPostNightsContract,
  stayPrepareCheckOutContract,
  // BT H6 (D-790).
  dayRatesFindContract,
  dayUseCancelContract,
  dayUseCheckInContract,
  dayUseCheckOutContract,
  dayUseCreateContract,
  dayUseGetContract,
  dayUsesFindContract,
  folioOnAccountContract,
  folioSplitContract,
  nightAuditRunContract,
  nightAuditRunsContract,
  ratePlanDayRateContract,
} from "@/lib/hotel/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { billFolio, settleFolio, settleOnAccount } from "@/lib/hotel/folio/folio-billing";
import { nightAudit, postCharge, postStayNights, reverseLine, splitLine, transferLines } from "@/lib/hotel/folio/folio-charges";
import { nightAuditRuns, runNightAuditNow } from "@/lib/hotel/front-desk/night-audit";
import { cancelDayUse, checkInDayUse, checkOutDayUse, createDayUse, dayRatesOf, dayUsesOn, readDayUse, setDayRate } from "@/lib/hotel/reservations/day-use";
import { findFolios, openFolio, readFolio } from "@/lib/hotel/folio/folio-store";
import { checkIn } from "@/lib/hotel/front-desk/check-in";
import { checkOut, prepareCheckOut } from "@/lib/hotel/front-desk/check-out";
import type { HotelActor } from "@/lib/hotel/front-desk/front-desk-access";
import { cancelWithAdvance, noShowWithAdvance } from "@/lib/hotel/money/cancel-refund";
import { moveRoom } from "@/lib/hotel/front-desk/room-move";
import { frontDeskBoard, inHouseRooms, readStay } from "@/lib/hotel/front-desk/stay-views";
import { findGuests, readGuest, saveGuest, setGuestStatus } from "@/lib/hotel/guests/guests";
import { addGuestPaper, changeGuestPaper, guestPaperLink, listGuestPapers, openGuestPaper, removeGuestPaper, type GuestPaperActor } from "@/lib/hotel/guests/guest-papers";
import { hotelSettingsFor, saveHotelSettings } from "@/lib/hotel/hotel-settings";
import { findRatePlans, quoteStay, saveRatePlan, setRatePlanStatus } from "@/lib/hotel/rates/rate-plans";
import { roomCalendar, searchAvailability } from "@/lib/hotel/reservations/availability";
import { findReservations, readReservation } from "@/lib/hotel/reservations/reservation-views";
import {
  addReservationRoom,
  amendReservation,
  assignReservationRoom,
  cancelReservationRoom,
  confirmReservation,
  createReservation,
  setReservationGuests,
} from "@/lib/hotel/reservations/reservations";
import { findRoomTypes, saveRoomType, setRoomTypeStatus } from "@/lib/hotel/rooms/room-types";
import { readRoomMap, saveRoomLayout } from "@/lib/hotel/rooms/room-map";
import { findRooms, saveRoom, setRoomState, setRoomStatus } from "@/lib/hotel/rooms/rooms";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { findDeposits, keepDeposit, refundDeposit, takeDeposit } from "@/lib/hotel/money/deposits";
import { deskPayWays } from "@/lib/hotel/money/hotel-money-postings";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { memberSession } from "@/lib/port-shims/contract-routes";
import { tillActor } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT H1 Hotel (D-781; packages/contracts/src/routes/hotel.ts): rooms and room types with their status, rate plans and the
 * quote, availability and the room calendar, the guest register, room-night reservations and the hotel settings, all
 * under the type-only feature `hotel.pms` (the contract gate answers 403 MODULE_DISABLED for another type). Each route
 * calls a core service with the member's viewer (id, keys, branches). HTTP only. Never cached.
 *
 * BT H2 (D-784): the front desk, folios and deposits act as the till's actor (a member at a browser or a cashier on a paired
 * till): its viewer, the sale path's actor (a folio's final bill is a sale) and the audit context.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

/**
 * POS-155 (posmic c92591660, 5a0d653e5): the front desk's daily work done at the till (its Rooms view, the stay and booking
 * dialogs) is the person working it: the colleague switched in by PIN, with their own keys and branches, as the desk's money and
 * folios already were. The contract gate checks the same person's keys (lib/port-shims/contract-routes.ts, `auth: TILL`).
 */
async function tillViewerOf(request: FastifyRequest) {
  return (await tillActor(request as never, { posAccess: false })).viewer;
}

/** D-871 (POS-167): who acts on a guest's papers: the person at the screen (the till's actor: the member, or whoever took over by PIN). */
async function paperActorOf(request: FastifyRequest): Promise<GuestPaperActor> {
  const actor = await tillActor(request as never, { posAccess: false });
  return { viewer: actor.viewer, audit: actor.audit };
}

/**
 * D-871 (posmic apps/api/src/http/private-file.ts): a paper's bytes, shown in the page or a tab of its own and kept nowhere: no
 * cache, no sniffing, nothing it could load or run. A picture is sandboxed too; a PDF is not, because browsers refuse to show a
 * sandboxed one.
 */
function privateFileResponse(file: { name: string; contentType: string; bytes: Buffer }): Response {
  const ascii = file.name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(new Uint8Array(file.bytes), {
    status: 200,
    headers: {
      "content-type": file.contentType,
      "content-length": String(file.bytes.length),
      "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": file.contentType === "application/pdf" ? "default-src 'none'; frame-ancestors 'self'" : "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": "no-referrer",
    },
  });
}

/** Who acts at the desk (BT H2): the till's actor, without the till's own key (the contract named the hotel's keys). */
export async function hotelDeskActorOf(request: FastifyRequest): Promise<HotelActor> {
  const actor = await tillActor(request as never, { posAccess: false });
  return { viewer: actor.viewer, sale: { operator: actor.operator, sessionUserId: actor.sessionUserId, audit: actor.audit }, audit: actor.audit };
}

export default defineModule({
  name: "hotel",
  contracts: HOTEL_CONTRACTS,
  register(app) {
    // Settings.
    registerContractRoute(app, hotelSettingsGetContract, async ({ request }) => respond(await hotelSettingsFor(await viewerOf(request)), NO_STORE));
    registerContractRoute(app, hotelSettingsSaveContract, async ({ request, body }) => respond(await saveHotelSettings(body, await viewerOf(request)), NO_STORE));

    // Room types and rooms.
    registerContractRoute(app, roomTypesFindContract, async ({ request, query }) => respond({ roomTypes: await findRoomTypes(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, roomTypeCreateContract, async ({ request, body }) => respond(await saveRoomType(null, body, await viewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, roomTypeUpdateContract, async ({ request, params, body }) => respond(await saveRoomType(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, roomTypeStatusContract, async ({ request, params, body }) => respond(await setRoomTypeStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, roomsFindContract, async ({ request, query }) => respond({ rooms: await findRooms(query, await tillViewerOf(request)) }, NO_STORE));
    // D-820: the room map.
    registerContractRoute(app, roomMapGetContract, async ({ request, query }) => respond(await readRoomMap(query, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, roomMapLayoutContract, async ({ request, body }) => respond(await saveRoomLayout(body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, roomCreateContract, async ({ request, body }) => respond(await saveRoom(null, body, await viewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, roomUpdateContract, async ({ request, params, body }) => respond(await saveRoom(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, roomStatusContract, async ({ request, params, body }) => respond(await setRoomStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, roomStateContract, async ({ request, params, body }) => respond(await setRoomState(params.id, body, await tillViewerOf(request)), NO_STORE));

    // Rate plans and the quote.
    registerContractRoute(app, ratePlansFindContract, async ({ request, query }) => respond({ ratePlans: await findRatePlans(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, ratePlanCreateContract, async ({ request, body }) => respond(await saveRatePlan(null, body, await viewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, ratePlanUpdateContract, async ({ request, params, body }) => respond(await saveRatePlan(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, ratePlanStatusContract, async ({ request, params, body }) => respond(await setRatePlanStatus(params.id, body.status, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, hotelQuoteContract, async ({ request, body }) => respond(await quoteStay(body, await viewerOf(request)), NO_STORE));

    // Availability and the room calendar.
    registerContractRoute(app, hotelAvailabilityContract, async ({ request, query }) => respond(await searchAvailability(query, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, hotelCalendarContract, async ({ request, query }) => respond(await roomCalendar(query, await tillViewerOf(request)), NO_STORE));

    // The guest register.
    registerContractRoute(app, guestsFindContract, async ({ request, query }) =>
      respond({ guests: await findGuests({ ...(query.q ? { q: query.q } : {}), ...(query.vip ? { vip: query.vip === "true" } : {}), ...(query.status ? { status: query.status } : {}) }, await viewerOf(request)) }, NO_STORE),
    );
    registerContractRoute(app, guestCreateContract, async ({ request, body }) => respond(await saveGuest(null, body, await tillViewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, guestGetContract, async ({ request, params }) => respond(await readGuest(params.id, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, guestUpdateContract, async ({ request, params, body }) => respond(await saveGuest(params.id, body, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, guestStatusContract, async ({ request, params, body }) => respond(await setGuestStatus(params.id, body.status, await viewerOf(request)), NO_STORE));

    // D-871 (POS-167), hotel port T4: a guest's papers; the link's url is the posify path (`/api/hotel/guest-files/...`), as registerContractRoute serves it.
    registerContractRoute(app, guestDocumentsFindContract, async ({ request, params }) => respond(await listGuestPapers(params.id, (await paperActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, guestDocumentAddContract, async ({ request, params, body }) => respond(await addGuestPaper(params.id, body, await paperActorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, guestDocumentChangeContract, async ({ request, params, body }) => respond(await changeGuestPaper(params.id, params.documentId, body, await paperActorOf(request)), NO_STORE));
    registerContractRoute(app, guestDocumentRemoveContract, async ({ request, params }) => respond(await removeGuestPaper(params.id, params.documentId, await paperActorOf(request)), NO_STORE));
    registerContractRoute(app, guestDocumentLinkContract, async ({ request, params }) => {
      const { token, ...link } = await guestPaperLink(params.id, params.documentId, (await paperActorOf(request)).viewer);
      return respond({ url: guestDocumentFileContract.path.replace(/^\/api\/v1\//, "/api/").replace(":token", token), ...link }, NO_STORE);
    });
    registerContractRoute(app, guestDocumentFileContract, async ({ request, params }) => privateFileResponse(await openGuestPaper(params.token, await paperActorOf(request))));

    // Reservations.
    registerContractRoute(app, reservationsFindContract, async ({ request, query }) => respond({ reservations: await findReservations(query, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, reservationCreateContract, async ({ request, body }) => respond(await createReservation(body, await tillViewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, reservationGetContract, async ({ request, params }) => respond(await readReservation(params.id, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, reservationAmendContract, async ({ request, params, body }) => respond(await amendReservation(params.id, body, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, reservationConfirmContract, async ({ request, params, body }) => respond(await confirmReservation(params.id, body, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, reservationCancelContract, async ({ request, params, body }) => respond(await cancelWithAdvance(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, reservationNoShowContract, async ({ request, params, body }) => respond(await noShowWithAdvance(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, reservationAddRoomContract, async ({ request, params, body }) => respond(await addReservationRoom(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, reservationCancelRoomContract, async ({ request, params, body }) => respond(await cancelReservationRoom(params.id, params.lineId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, reservationAssignRoomContract, async ({ request, params, body }) => respond(await assignReservationRoom(params.id, params.lineId, body, await tillViewerOf(request)), NO_STORE));
    registerContractRoute(app, reservationGuestsContract, async ({ request, params, body }) => respond(await setReservationGuests(params.id, body, await tillViewerOf(request)), NO_STORE));

    // BT H2 (D-784): the front desk.
    registerContractRoute(app, frontDeskBoardContract, async ({ request, query }) => respond(await frontDeskBoard(query, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, nightAuditContract, async ({ request, body }) => respond(await nightAudit(body.locationId, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, inHouseContract, async ({ request, query }) => respond({ stays: await inHouseRooms(query, (await hotelDeskActorOf(request)).viewer) }, NO_STORE));
    registerContractRoute(app, stayGetContract, async ({ request, params }) => respond(await readStay(params.id, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, stayCheckInContract, async ({ request, params, body }) => respond(await checkIn(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, stayPrepareCheckOutContract, async ({ request, params, body }) => respond(await prepareCheckOut(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, stayCheckOutContract, async ({ request, params, body }) => respond(await checkOut(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, stayMoveRoomContract, async ({ request, params, body }) => respond(await moveRoom(params.id, params.lineId, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, stayPostNightsContract, async ({ request, params }) => respond(await postStayNights(params.id, await hotelDeskActorOf(request)), NO_STORE));

    // BT H2 (D-784): folios.
    registerContractRoute(app, foliosFindContract, async ({ request, query }) => respond({ folios: await findFolios(query, (await hotelDeskActorOf(request)).viewer) }, NO_STORE));
    registerContractRoute(app, folioOpenContract, async ({ request, body }) => respond(await openFolio(body, await hotelDeskActorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, folioGetContract, async ({ request, params }) => respond(await readFolio(params.id, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, folioChargeContract, async ({ request, params, body }) => respond(await postCharge(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, folioReverseContract, async ({ request, params, body }) => respond(await reverseLine(params.id, params.lineId, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, folioTransferContract, async ({ request, params, body }) => respond(await transferLines(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, folioBillContract, async ({ request, params, body }) => respond(await billFolio(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, folioSettleContract, async ({ request, params, body }) => respond(await settleFolio(params.id, body, await hotelDeskActorOf(request)), NO_STORE));

    // BT H2 (D-784): guests' deposits.
    registerContractRoute(app, depositsFindContract, async ({ request, query }) => respond(await findDeposits(query, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, deskPayWaysContract, async ({ request }) => {
      await hotelDeskActorOf(request);
      return respond({ payWays: await deskPayWays() }, NO_STORE);
    });
    registerContractRoute(app, depositTakeContract, async ({ request, body }) => respond(await takeDeposit(body, await hotelDeskActorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, depositRefundContract, async ({ request, params, body }) => respond(await refundDeposit(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, depositKeepContract, async ({ request, params, body }) => respond(await keepDeposit(params.id, body, await hotelDeskActorOf(request)), NO_STORE));

    // BT H5 (D-789): a folio's pay link and the give-back of a paid one.
    // BT H6 (D-790): a line split between folios, a company folio on account, the night audit runs, day use and day rates.
    registerContractRoute(app, folioSplitContract, async ({ request, params, body }) => respond(await splitLine(params.id, params.lineId, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, folioOnAccountContract, async ({ request, params, body }) => respond(await settleOnAccount(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, nightAuditRunsContract, async ({ request, query }) => respond({ runs: await nightAuditRuns(query, (await hotelDeskActorOf(request)).viewer) }, NO_STORE));
    registerContractRoute(app, nightAuditRunContract, async ({ request, body }) => respond(await runNightAuditNow(body, await hotelDeskActorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, dayUsesFindContract, async ({ request, query }) => respond({ dayUses: await dayUsesOn(query, (await hotelDeskActorOf(request)).viewer) }, NO_STORE));
    registerContractRoute(app, dayUseCreateContract, async ({ request, body }) => respond(await createDayUse(body, await viewerOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, dayUseGetContract, async ({ request, params }) => respond(await readDayUse(params.id, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, dayUseCheckInContract, async ({ request, params, body }) => respond(await checkInDayUse(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, dayUseCheckOutContract, async ({ request, params, body }) => respond(await checkOutDayUse(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, dayUseCancelContract, async ({ request, params, body }) => respond(await cancelDayUse(params.id, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, dayRatesFindContract, async ({ request }) => respond({ plans: await dayRatesOf(await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, ratePlanDayRateContract, async ({ request, params, body }) => respond(await setDayRate(params.id, body, await viewerOf(request)), NO_STORE));
  },
});
