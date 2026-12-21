import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import {
  WHOLESALE_NETWORK_CONTRACTS,
  moqCheckContract,
  moqFlagClearContract,
  moqFlagsListContract,
  moqOverrideContract,
  moqRuleSaveContract,
  moqRuleVoidContract,
  moqRulesListContract,
  networkAreaCreateContract,
  networkAreaUpdateContract,
  networkCustomerGetContract,
  networkCustomerSetContract,
  networkCustomersListContract,
  networkOfferSaveContract,
  networkOffersListContract,
  networkOrdersListContract,
  networkPickersContract,
  networkReportContract,
  networkTerritoriesListContract,
  networkTerritoryCreateContract,
  networkTerritoryUpdateContract,
} from "@/lib/contracts/wave3";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { customerPlace, listNetworkCustomers, listParents, listReps, setCustomerPlace } from "@/lib/wholesale/network/customer-network";
import { listPromotionNetworkTerms, savePromotionNetworkTerms } from "@/lib/wholesale/network/network-offers";
import { listNetworkOrders } from "@/lib/wholesale/network/network-orders";
import { salesByNetwork } from "@/lib/wholesale/network/network-reports";
import { createArea, createTerritory, listTerritories, updateArea, updateTerritory } from "@/lib/wholesale/network/territories";
import { checkMoq, clearMoqFlag, grantMoqOverride, listMoqFlags, listMoqRules, saveMoqRule, voidMoqRule } from "@/lib/wholesale/moq/moq-store";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT W1 Wholesale (D-763; packages/contracts/src/routes/wholesale-network.ts): the dealer network (`wholesaleNetwork.*`,
 * the type-only `wholesale.network`) and customer minimum orders (`moq.*`, the shared switch). HTTP only: core checks the
 * switch, the hierarchy and every rule. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return {
    userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null,
    permissions: session.user.permissions ?? [],
    isOwner: session.user.isOwner === true,
    audit: auditContextOf(request, session.user),
  };
}

async function viewerOf(request: FastifyRequest) {
  return inventoryViewerOf((await memberSession(request)).user);
}

export default defineModule({
  name: "wholesale-network",
  contracts: WHOLESALE_NETWORK_CONTRACTS,
  register(app) {
    // The network: territories and areas.
    registerContractRoute(app, networkTerritoriesListContract, async ({ query }) => respond(await listTerritories({ includeClosed: query.includeClosed === "true" }), NO_STORE));
    registerContractRoute(app, networkTerritoryCreateContract, async ({ request, body }) => respond(await createTerritory(body, await actorOf(request)), { ...NO_STORE, status: 201 }));
    registerContractRoute(app, networkTerritoryUpdateContract, async ({ request, params, body }) => respond(await updateTerritory(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, networkAreaCreateContract, async ({ request, body }) => respond(await createArea(body, await actorOf(request)), { ...NO_STORE, status: 201 }));
    registerContractRoute(app, networkAreaUpdateContract, async ({ request, params, body }) => respond(await updateArea(params.id, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, networkPickersContract, async () => {
      const [reps, parents] = await Promise.all([listReps(), listParents()]);
      return respond({ ...reps, ...parents }, NO_STORE);
    });
    // A customer's place, the lists by place.
    registerContractRoute(app, networkCustomersListContract, async ({ query }) => respond(await listNetworkCustomers(query), NO_STORE));
    registerContractRoute(app, networkCustomerGetContract, async ({ params }) => respond(await customerPlace(params.customerId), NO_STORE));
    registerContractRoute(app, networkCustomerSetContract, async ({ request, params, body }) => respond(await setCustomerPlace(params.customerId, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, networkOrdersListContract, async ({ request, query }) => respond(await listNetworkOrders(query, await viewerOf(request)), NO_STORE));
    // Offers kept to trades or territories; the report.
    registerContractRoute(app, networkOffersListContract, async () => respond(await listPromotionNetworkTerms(), NO_STORE));
    registerContractRoute(app, networkOfferSaveContract, async ({ request, params, body }) => respond(await savePromotionNetworkTerms(params.promotionId, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, networkReportContract, async ({ request, query }) => respond(await salesByNetwork(query, await viewerOf(request)), NO_STORE));
    // Customer minimum orders.
    registerContractRoute(app, moqRulesListContract, async ({ query }) => respond(await listMoqRules(query), NO_STORE));
    registerContractRoute(app, moqRuleSaveContract, async ({ request, body }) => respond(await saveMoqRule(body, await actorOf(request)), { ...NO_STORE, status: 201 }));
    registerContractRoute(app, moqRuleVoidContract, async ({ request, params }) => respond(await voidMoqRule(params.id, await actorOf(request)), NO_STORE));
    registerContractRoute(app, moqCheckContract, async ({ body }) => respond(await checkMoq(body), NO_STORE));
    registerContractRoute(app, moqOverrideContract, async ({ request, body }) => respond(await grantMoqOverride(body, await actorOf(request)), { ...NO_STORE, status: 201 }));
    registerContractRoute(app, moqFlagsListContract, async ({ query }) => respond(await listMoqFlags(query), NO_STORE));
    registerContractRoute(app, moqFlagClearContract, async ({ request, params, body }) => respond(await clearMoqFlag(params.id, body, await actorOf(request)), NO_STORE));
  },
});
