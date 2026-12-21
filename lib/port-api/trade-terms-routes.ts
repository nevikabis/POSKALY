import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import { TRADE_TERMS_CONTRACTS, tradeApplyContract, tradePoliciesListContract, tradePolicySaveContract, tradeSalesContract, tradeTillContract } from "@/lib/contracts/wave2";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { applyTradeTerms, salesByTradeType, tillTradeView } from "@/lib/hardware/trade-customers";
import { listTradeFloorPolicies, saveTradeFloorPolicy } from "@/lib/hardware/trade-floor-policy";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT HP2 (D-750; packages/contracts/src/routes/trade-terms.ts): the customer trade type's floor policy, the till's view of
 * a customer's trade, the trade's terms applied to its customers and the sales report by trade type. HTTP only: core checks
 * the switch and every rule. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return { userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null, audit: auditContextOf(request, session.user) };
}

export default defineModule({
  name: "trade-terms",
  contracts: TRADE_TERMS_CONTRACTS,
  register(app) {
    registerContractRoute(app, tradePoliciesListContract, async () => respond(await listTradeFloorPolicies(), NO_STORE));
    registerContractRoute(app, tradePolicySaveContract, async ({ request, params, body }) => respond(await saveTradeFloorPolicy(params.tradeType, { policy: body.policy, note: body.note ?? null }, await actorOf(request)), NO_STORE));
    registerContractRoute(app, tradeTillContract, async ({ params }) => respond(await tillTradeView(params.customerId), NO_STORE));
    registerContractRoute(app, tradeApplyContract, async ({ request, params }) => respond(await applyTradeTerms(params.tradeType, await actorOf(request)), NO_STORE));
    registerContractRoute(app, tradeSalesContract, async ({ request, query }) => {
      const session = await memberSession(request);
      return respond(await salesByTradeType(query, inventoryViewerOf(session.user)), NO_STORE);
    });
  },
});
