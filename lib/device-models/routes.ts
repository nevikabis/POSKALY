import {
  DEVICE_MODELS_CONTRACTS,
  deviceModelsCreateContract,
  deviceModelsFindContract,
  deviceModelsGetContract,
  deviceModelsUpdateContract,
  modelAccessoriesContract,
  productModelGetContract,
  productModelSaveContract,
} from "@/lib/contracts/device-models";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { accessoriesFor, createModel, listModels, readModel, readProductModel, setProductModel, updateModel } from "@/lib/device-models/device-models";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT T2 Electronics (D-770; packages/contracts/src/routes/device-models.ts): models and the accessories that fit them, a
 * shared feature (the owner's switch in Settings → Inventory, checked by core on a write). HTTP only. Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

export default defineModule({
  name: "device-models",
  contracts: DEVICE_MODELS_CONTRACTS,
  register(app) {
    registerContractRoute(app, deviceModelsFindContract, async ({ query }) => respond(await listModels(query), NO_STORE));

    registerContractRoute(app, deviceModelsCreateContract, async ({ body }) => respond(await createModel(body), { status: 201 }));

    registerContractRoute(app, modelAccessoriesContract, async ({ query }) => respond(await accessoriesFor(query), NO_STORE));

    registerContractRoute(app, productModelGetContract, async ({ params }) => respond(await readProductModel(params.productId), NO_STORE));

    registerContractRoute(app, productModelSaveContract, async ({ params, body }) => setProductModel(params.productId, body.modelId));

    registerContractRoute(app, deviceModelsGetContract, async ({ params }) => respond(await readModel(params.id), NO_STORE));

    registerContractRoute(app, deviceModelsUpdateContract, async ({ params, body }) => updateModel(params.id, body));
  },
});
