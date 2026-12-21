import {
  warrantyClaimFaultyContract,
  warrantyClaimGetContract,
  warrantyClaimListContract,
  warrantyClaimMoveContract,
  warrantyClaimNoteContract,
  warrantyClaimOpenContract,
  warrantyClaimOptionsContract,
  warrantyClaimRefundContract,
  warrantyClaimReplaceContract,
  warrantyLookupContract,
} from "@/lib/contracts/warranty-claims";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf, type InventoryActor } from "@/lib/inventory/inventory-actor";
import { requestKeyOf } from "@/lib/purchasing/purchasing-actor";
import {
  claimRefundOptions,
  faultyReturnOptions,
  getWarrantyClaim,
  listWarrantyClaims,
  lookupWarranty,
  moveWarrantyClaim,
  noteWarrantyClaim,
  openWarrantyClaim,
  refundWarrantyClaim,
  replaceWarrantyClaim,
  settleFaultyUnit,
} from "@/lib/warranty/warranty-claims";
import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import { auditContextOf, memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT port wave 4: posmic CG-44 (D-497) inventory-ops routes, the warranty claims only (picking lists and reorder are not this wave):
 * warranty claims. HTTP only: each route calls a service of packages/core
 * with the member's viewer (their branches, their keys) and, for a write, the
 * audit context. The contract gate has checked the module, the plan feature
 * and the key; the services check the branch and the finer keys.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return { session, viewer: inventoryViewerOf(session.user) };
}

async function actorOf(request: FastifyRequest): Promise<InventoryActor> {
  const { session, viewer } = await viewerOf(request);
  return { ...viewer, audit: auditContextOf(request, session.user) };
}

const idempotencyKey = (request: FastifyRequest): string | null => {
  const value = request.headers.get("idempotency-key");
  return typeof value === "string" ? value : null;
};

/** A list's cursor: the next page's number. */
const pageOf = (cursor: string | undefined) => {
  const page = cursor && /^p\d{1,6}$/.test(cursor) ? Number(cursor.slice(1)) : 1;
  return page > 0 ? page : 1;
};

export default defineModule({
  name: "warranty-claims",
  contracts: [],
  register(app) {
    // ── Warranty claims ──
    registerContractRoute(app, warrantyClaimListContract, async ({ request, query }) => {
      const page = pageOf(query.cursor);
      const result = await listWarrantyClaims(
        { page, limit: query.limit, status: query.status, ...(query.search ? { search: query.search } : {}), ...(query.location ? { location: query.location } : {}) },
        (await viewerOf(request)).viewer,
      );
      return respond({ items: result.items, nextCursor: page * query.limit < result.total ? `p${page + 1}` : null }, NO_STORE);
    });
    registerContractRoute(app, warrantyLookupContract, async ({ request, query }) => respond({ lines: await lookupWarranty(query, (await viewerOf(request)).viewer) }, NO_STORE));
    registerContractRoute(app, warrantyClaimOpenContract, async ({ request, body }) => {
      const actor = await actorOf(request);
      const requestKey = requestKeyOf(actor.userId, idempotencyKey(request));
      return respond(await openWarrantyClaim({ ...body, ...(requestKey ? { requestKey } : {}) }, actor), { status: 201 });
    });
    registerContractRoute(app, warrantyClaimGetContract, async ({ request, params }) => respond(await getWarrantyClaim(params.id, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, warrantyClaimOptionsContract, async ({ request, params }) => {
      const { viewer } = await viewerOf(request);
      const [saleReturns, receiptLines] = await Promise.all([claimRefundOptions(params.id, viewer), faultyReturnOptions(params.id, viewer)]);
      return respond({ saleReturns, receiptLines }, NO_STORE);
    });
    registerContractRoute(app, warrantyClaimMoveContract, async ({ request, params, body }) => respond(await moveWarrantyClaim(params.id, body, await actorOf(request))));
    registerContractRoute(app, warrantyClaimNoteContract, async ({ request, params, body }) => respond(await noteWarrantyClaim(params.id, body.note, await actorOf(request))));
    registerContractRoute(app, warrantyClaimReplaceContract, async ({ request, params, body }) => respond(await replaceWarrantyClaim(params.id, body, await actorOf(request))));
    registerContractRoute(app, warrantyClaimRefundContract, async ({ request, params, body }) => respond(await refundWarrantyClaim(params.id, body, await actorOf(request))));
    registerContractRoute(app, warrantyClaimFaultyContract, async ({ request, params, body }) => respond(await settleFaultyUnit(params.id, body, await actorOf(request))));
  },
});
