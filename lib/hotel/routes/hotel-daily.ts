import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  HOTEL_DAILY_CONTRACTS,
  auditReviewDecideContract,
  auditReviewsContract,
  minibarConfirmContract,
  minibarItemAddContract,
  minibarItemArchiveContract,
  minibarItemsContract,
  minibarSheetContract,
  nightAuditRetryContract,
  nightAuditStatusContract,
  taskMinibarCountContract,
  taskMinibarItemsContract,
} from "@/lib/hotel/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { hotelDeskActorOf } from "./hotel";
import { nightAuditStatus, retryNightAuditNow } from "@/lib/hotel/front-desk/night-audit";
import { auditReviews, decideAuditReview } from "@/lib/hotel/front-desk/night-audit-reviews";
import { addMinibarItem, archiveMinibarItem, confirmCheckOutMinibar, minibarItemsOfTask, minibarSheet, recordStayOverCount, roomTypeMinibar } from "@/lib/hotel/housekeeping/minibar";
import type { HotelOpsActor } from "@/lib/hotel/housekeeping/ops-access";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * HC lane D (D-813; packages/contracts/src/routes/hotel-daily.ts): the night audit's status, a run's failures retried, the
 * review list and its decisions; a room type's minibar items, a stay's minibar sheet and the desk's confirmed count (charged
 * and out of stock once), a stay-over task's count. Under the type-only feature `hotel.pms`. Each route calls a core service
 * with the member's actor. HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** The front desk's actor (as the `hotel` module builds it): postCharge writes the folio under it. */

/** The housekeeping actor (as the `hotel-ops` module builds it). */
async function opsActorOf(request: FastifyRequest): Promise<HotelOpsActor> {
  const session = await memberSession(request);
  return { ...inventoryViewerOf(session.user), audit: auditContextOf(request, session.user) };
}

export default defineModule({
  name: "hotel-daily",
  contracts: HOTEL_DAILY_CONTRACTS,
  register(app) {
    // The night audit.
    registerContractRoute(app, nightAuditStatusContract, async ({ request }) => respond(await nightAuditStatus((await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, nightAuditRetryContract, async ({ request, params }) => respond(await retryNightAuditNow(params.id, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, auditReviewsContract, async ({ request }) => respond({ reviews: await auditReviews((await hotelDeskActorOf(request)).viewer) }, NO_STORE));
    registerContractRoute(app, auditReviewDecideContract, async ({ request, params, body }) => respond(await decideAuditReview(params.id, body, await hotelDeskActorOf(request)), NO_STORE));

    // The minibar.
    registerContractRoute(app, minibarItemsContract, async ({ request, params }) => respond({ items: await roomTypeMinibar(params.id, await opsActorOf(request)) }, NO_STORE));
    registerContractRoute(app, minibarItemAddContract, async ({ request, params, body }) => respond({ items: await addMinibarItem(params.id, body, await opsActorOf(request)) }, { status: 201, ...NO_STORE }));
    registerContractRoute(app, minibarItemArchiveContract, async ({ request, params }) => respond({ items: await archiveMinibarItem(params.id, await opsActorOf(request)) }, NO_STORE));
    registerContractRoute(app, minibarSheetContract, async ({ request, params }) => respond(await minibarSheet(params.id, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, minibarConfirmContract, async ({ request, params, body }) => respond(await confirmCheckOutMinibar(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, taskMinibarItemsContract, async ({ request, params }) => respond({ items: await minibarItemsOfTask(params.id, await opsActorOf(request)) }, NO_STORE));
    registerContractRoute(app, taskMinibarCountContract, async ({ request, params, body }) => respond(await recordStayOverCount(params.id, body, await opsActorOf(request)), { status: 201, ...NO_STORE }));
  },
});
