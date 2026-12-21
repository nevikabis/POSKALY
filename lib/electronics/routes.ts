import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  ELECTRONICS_CONTRACTS,
  deviceProfileGetContract,
  deviceProfileSaveContract,
  gradePricesGetContract,
  gradePricesSaveContract,
  serialAvailableContract,
  serialCustomerUnitsContract,
  serialTraceContract,
  warrantyCardIssueContract,
  warrantyCardListContract,
  warrantyCardPrintContract,
  unitActivationSaveContract,
  unitFactsGetContract,
  unitGradeSaveContract,
  unitPhotoAddContract,
  unitPhotosListContract,
  unitPhotoVoidContract,
} from "@/lib/contracts/electronics";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { readDeviceProfile, saveDeviceProfile } from "@/lib/electronics/device-profiles";
import { gradeUnit, readGradePrices, readUnitFacts, recordActivation, saveGradePrices } from "@/lib/electronics/device-units";
import { addUnitPhoto, listUnitPhotos, voidUnitPhoto } from "@/lib/electronics/unit-photos";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { availableSerials, customerSerialUnits, traceSerial } from "@/lib/inventory/serial-trace";
import { issueWarrantyCards, listWarrantyCards, printWarrantyCards } from "@/lib/warranty/warranty-cards";
import { memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT T1 Electronics (D-769; packages/contracts/src/routes/electronics.ts): a device's profile (the type-only feature, which
 * the contract gate checks), a unit's trace by serial or IMEI, a customer's units, a till's pick of units, and the sale's
 * warranty cards. HTTP only: each route calls a core service with the member's viewer. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

export default defineModule({
  name: "electronics",
  contracts: ELECTRONICS_CONTRACTS,
  register(app) {
    registerContractRoute(app, deviceProfileGetContract, async ({ params }) => respond(await readDeviceProfile(params.productId), NO_STORE));
    registerContractRoute(app, deviceProfileSaveContract, async ({ params, body }) => respond(await saveDeviceProfile(params.productId, body), NO_STORE));

    // BT T3 Electronics (D-771): a unit's activation and grade; a product's grade prices.
    registerContractRoute(app, unitFactsGetContract, async ({ request, params }) => respond(await readUnitFacts(params.serialId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, unitActivationSaveContract, async ({ request, params, body }) => respond(await recordActivation(params.serialId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, unitGradeSaveContract, async ({ request, params, body }) => respond(await gradeUnit(params.serialId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, gradePricesGetContract, async ({ params }) => respond(await readGradePrices(params.productId), NO_STORE));
    registerContractRoute(app, gradePricesSaveContract, async ({ params, body }) => respond(await saveGradePrices(params.productId, body.prices), NO_STORE));
    // BT E (D-775): the photos behind a unit's grade.
    registerContractRoute(app, unitPhotosListContract, async ({ request, params }) => respond(await listUnitPhotos(params.serialId, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, unitPhotoAddContract, async ({ request, params, body }) => respond(await addUnitPhoto(params.serialId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, unitPhotoVoidContract, async ({ request, params }) => respond(await voidUnitPhoto(params.serialId, params.photoId, await viewerOf(request)), NO_STORE));

    registerContractRoute(app, serialTraceContract, async ({ request, query }) => respond({ units: await traceSerial(query.q, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, serialCustomerUnitsContract, async ({ request, params }) => respond({ units: await customerSerialUnits(params.id, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, serialAvailableContract, async ({ request, query }) =>
      respond({ serials: await availableSerials({ productId: query.productId, variantId: query.variantId ?? null, locationId: query.locationId }, await viewerOf(request)) }, NO_STORE),
    );

    registerContractRoute(app, warrantyCardListContract, async ({ request, query }) => {
      const viewer = await viewerOf(request);
      return respond({ cards: await listWarrantyCards(query, { userId: viewer.userId, permissions: viewer.permissions, scope: viewer.scope }) }, NO_STORE);
    });
    registerContractRoute(app, warrantyCardPrintContract, async ({ request, body }) => {
      const viewer = await viewerOf(request);
      const cards = await printWarrantyCards(body, { userId: viewer.userId, permissions: viewer.permissions, scope: viewer.scope });
      return respond({ cards }, NO_STORE);
    });
    registerContractRoute(app, warrantyCardIssueContract, async ({ request, body }) => {
      const viewer = await viewerOf(request);
      return respond(await issueWarrantyCards(body.saleId, { userId: viewer.userId, permissions: viewer.permissions, scope: viewer.scope }), NO_STORE);
    });
  },
});
