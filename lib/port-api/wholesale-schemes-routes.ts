import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  WHOLESALE_SCHEMES_CONTRACTS,
  wholesaleSchemesClaimCancelContract,
  wholesaleSchemesClaimCreateContract,
  wholesaleSchemesClaimGetContract,
  wholesaleSchemesClaimSettleContract,
  wholesaleSchemesClaimsListContract,
  wholesaleSchemesCloseContract,
  wholesaleSchemesCreateContract,
  wholesaleSchemesGetContract,
  wholesaleSchemesListContract,
  wholesaleSchemesReportContract,
} from "@/lib/contracts/wave3";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { cancelSchemeClaim, createSchemeClaim, getSchemeClaim, listSchemeClaims, schemeReport, settleSchemeClaim } from "@/lib/wholesale/schemes/scheme-claims";
import { closeSupplierScheme, createSupplierScheme, getSupplierScheme, listSupplierSchemes } from "@/lib/wholesale/schemes/schemes";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT W3 Wholesale (D-765; packages/contracts/src/routes/wholesale-schemes.ts): supplier schemes, their claims and
 * settlements, and the scheme report. HTTP only: core checks the type-only feature (`wholesale.schemes`) and every rule.
 * Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return { session, viewer: { ...purchasingViewerOf(session.user), canViewCost: inventoryViewerOf(session.user).canViewCost } };
}

async function actorOf(request: FastifyRequest) {
  const { session, viewer } = await viewerOf(request);
  return { ...viewer, audit: auditContextOf(request, session.user) };
}

export default defineModule({
  name: "wholesale-schemes",
  contracts: WHOLESALE_SCHEMES_CONTRACTS,
  register(app) {
    registerContractRoute(app, wholesaleSchemesListContract, async ({ request, query }) => respond(await listSupplierSchemes(query, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, wholesaleSchemesReportContract, async ({ request, query }) => respond(await schemeReport(query, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, wholesaleSchemesClaimsListContract, async ({ request, query }) => respond(await listSchemeClaims(query, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, wholesaleSchemesClaimGetContract, async ({ request, params }) => respond(await getSchemeClaim(params.id, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, wholesaleSchemesClaimCreateContract, async ({ request, body }) => respond(await createSchemeClaim(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, wholesaleSchemesClaimCancelContract, async ({ request, params, body }) => respond(await cancelSchemeClaim(params.id, await actorOf(request), body.note ?? null), NO_STORE));
    registerContractRoute(app, wholesaleSchemesClaimSettleContract, async ({ request, params, body }) =>
      respond(await settleSchemeClaim(params.id, body.kind === "money" ? { ...body, receivedAt: body.receivedAt ? new Date(body.receivedAt) : undefined } : body, await actorOf(request)), NO_STORE),
    );
    registerContractRoute(app, wholesaleSchemesGetContract, async ({ request, params }) => respond(await getSupplierScheme(params.id, (await viewerOf(request)).viewer), NO_STORE));
    registerContractRoute(app, wholesaleSchemesCreateContract, async ({ request, body }) => respond(await createSupplierScheme(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, wholesaleSchemesCloseContract, async ({ request, params, body }) => respond(await closeSupplierScheme(params.id, body.to, await actorOf(request), body.note ?? null), NO_STORE));
  },
});
