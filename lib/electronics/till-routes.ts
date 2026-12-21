import { TILL_DEVICES_CONTRACTS, tillDeviceAccessoriesContract, tillDeviceFacetsContract, tillDeviceFindContract, tillDeviceSuggestionsContract } from "@/lib/contracts/till-devices";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { cartSuggestions } from "@/lib/electronics/cart-suggestions";
import { deviceAccessories } from "@/lib/electronics/device-accessories";
import { tillFindDevices, tillSpecFacets } from "@/lib/electronics/till-spec-compare";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT E2 Electronics (D-749; packages/contracts/src/routes/till-devices.ts): the till's device tools, shared features read
 * by core (the switches are core's to check). HTTP only. Never cached (stock and switches change under the till).
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

export default defineModule({
  name: "till-devices",
  contracts: TILL_DEVICES_CONTRACTS,
  register(app) {
    registerContractRoute(app, tillDeviceFacetsContract, async () => respond(await tillSpecFacets(), NO_STORE));
    registerContractRoute(app, tillDeviceFindContract, async ({ body }) =>
      respond(await tillFindDevices({ q: body.q ?? null, ramGb: body.ramGb ?? null, storageGb: body.storageGb ?? null, locationId: body.locationId, inStock: body.inStock === true }), NO_STORE),
    );
    registerContractRoute(app, tillDeviceAccessoriesContract, async ({ query }) => respond(await deviceAccessories({ productId: query.productId, locationId: query.locationId ?? null }), NO_STORE));
    registerContractRoute(app, tillDeviceSuggestionsContract, async ({ body }) => respond(await cartSuggestions({ productIds: body.productIds, locationId: body.locationId }), NO_STORE));
  },
});
