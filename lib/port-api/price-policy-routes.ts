import {
  PRICE_POLICY_CONTRACTS,
  bulkPriceApplyContract,
  bulkPricePreviewContract,
  customerTradeTypeGetContract,
  customerTradeTypeSaveContract,
  priceFloorsCheckContract,
  priceFloorsGetContract,
  priceFloorsSaveContract,
  tradeTypeSummaryContract,
  tradeTypesGetContract,
  tradeTypeTermsSaveContract,
} from "@/lib/contracts/wave2";
import { registerContractRoute, respond } from "@/lib/restaurant/api/router";
import { customersByTradeType, listTradeTypes, saveTradeTypeTerms, setCustomerTradeType, tradeTypeOf } from "@/lib/customers/trade-types";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";
import { applyBulkPrice, previewBulkPrice } from "@/lib/price-policy/bulk-price";
import { checkPriceFloor, readFloors, saveFloor } from "@/lib/price-policy/price-floors";
import type { PortRequest as FastifyRequest } from "@/lib/restaurant/api/router";
import { auditContextOf, memberSession } from "@/lib/restaurant/api/access";
import { defineModule } from "@/lib/restaurant/api/router";

/**
 * BT A shared (D-774; packages/contracts/src/routes/price-policy.ts): price floors, the bulk price change and customer
 * trade types. HTTP only: core checks the switches and every rule. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function actorOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return { userId: isValidId(session.user.id) ? session.user.id.toLowerCase() : null, audit: auditContextOf(request, session.user) };
}

export default defineModule({
  name: "price-policy",
  contracts: PRICE_POLICY_CONTRACTS,
  register(app) {
    registerContractRoute(app, priceFloorsCheckContract, async ({ body }) => respond(await checkPriceFloor({ locationId: body.locationId ?? null, lines: body.lines }), NO_STORE));
    registerContractRoute(app, priceFloorsGetContract, async ({ params }) => respond(await readFloors(params.productId), NO_STORE));
    registerContractRoute(app, priceFloorsSaveContract, async ({ request, params, body }) => respond(await saveFloor(params.productId, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, bulkPricePreviewContract, async ({ body }) => respond(await previewBulkPrice(body), NO_STORE));
    registerContractRoute(app, bulkPriceApplyContract, async ({ request, body }) => respond(await applyBulkPrice(body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, tradeTypeSummaryContract, async () => respond(await customersByTradeType(), NO_STORE));
    registerContractRoute(app, tradeTypesGetContract, async () => respond(await listTradeTypes(), NO_STORE));
    registerContractRoute(app, tradeTypeTermsSaveContract, async ({ request, params, body }) => respond(await saveTradeTypeTerms(params.tradeType, body, await actorOf(request)), NO_STORE));
    registerContractRoute(app, customerTradeTypeGetContract, async ({ params }) => respond(await tradeTypeOf(params.customerId), NO_STORE));
    registerContractRoute(app, customerTradeTypeSaveContract, async ({ request, params, body }) => respond(await setCustomerTradeType(params.customerId, body, await actorOf(request)), NO_STORE));
  },
});
