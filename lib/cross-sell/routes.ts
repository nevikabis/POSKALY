import { CROSS_SELL_CONTRACTS, crossSellGetContract, crossSellSaveContract } from "@/lib/contracts/cross-sell";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { readCrossSell, saveCrossSell } from "@/lib/cross-sell/cross-sell";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT T3 Electronics (D-771; packages/contracts/src/routes/cross-sell.ts): a product's cross-sell suggestions, a shared
 * feature (the owner's switch in Settings → POS, checked by core on a save). HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

export default defineModule({
  name: "cross-sell",
  contracts: CROSS_SELL_CONTRACTS,
  register(app) {
    registerContractRoute(app, crossSellGetContract, async ({ params }) => respond(await readCrossSell(params.productId), NO_STORE));
    registerContractRoute(app, crossSellSaveContract, async ({ params, body }) => respond(await saveCrossSell(params.productId, body.productIds), NO_STORE));
  },
});
