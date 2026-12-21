import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  REQUISITIONS_CONTRACTS,
  requisitionsCancelContract,
  requisitionsConvertContract,
  requisitionsCreateContract,
  requisitionsDecideContract,
  requisitionsGetContract,
  requisitionsListContract,
} from "@/lib/contracts/wave3";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { cancelRequisition, convertRequisitionToOrder, createRequisition, decideRequisition, getRequisition, listRequisitions } from "@/lib/requisitions/requisitions";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT W3 Wholesale (D-765; packages/contracts/src/routes/requisitions.ts): a branch's purchase requisitions, their approval
 * and their conversion into purchase orders. HTTP only: core checks Settings → Inventory "Purchase requisitions", the
 * branch, the approver and every quantity. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return { session, viewer: purchasingViewerOf(session.user) };
}

async function actorOf(request: FastifyRequest) {
  const { session, viewer } = await viewerOf(request);
  return { ...viewer, audit: auditContextOf(request, session.user) };
}

export default defineModule({
  name: "requisitions",
  contracts: REQUISITIONS_CONTRACTS,
  register(app) {
    registerContractRoute(app, requisitionsListContract, async ({ request, query }) => respond(await listRequisitions(query, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, requisitionsGetContract, async ({ request, params }) => respond(await getRequisition(params.id, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, requisitionsCreateContract, async ({ request, body }) => respond(await createRequisition(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, requisitionsDecideContract, async ({ request, params, body }) => respond(await decideRequisition(params.id, body.decision, body.note ?? null, await actorOf(request)), NO_STORE));
    registerContractRoute(app, requisitionsCancelContract, async ({ request, params, body }) => respond(await cancelRequisition(params.id, body.note ?? null, await actorOf(request)), NO_STORE));
    registerContractRoute(app, requisitionsConvertContract, async ({ request, params, body }) =>
      respond(await convertRequisitionToOrder(params.id, { ...body, expectedDate: body.expectedDate ? new Date(body.expectedDate) : null }, await actorOf(request)), NO_STORE),
    );
  },
});
