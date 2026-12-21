import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { MAX_BIN_LENGTH } from "@/lib/inventory/bins";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { recordId } from "@/lib/inventory/inventory-schemas";
import { setStockLevelBin } from "@/lib/inventory/stock-ledger-bins";

const BinSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  locationId: recordId,
  /** Empty or null: no bin. */
  bin: z.string().max(MAX_BIN_LENGTH * 2).nullable(),
});

/** PUT /api/inventory/shelf — where one item sits at a branch (its aisle, shelf or bin); empty clears it. */
export const PUT = withApi(
  { auth: "user", permission: "inventory.adjust", rateLimit: { action: "inventory:bin", preset: "moderate" } },
  async ({ request, session }) =>
    successResponse({ level: await setStockLevelBin(await validateBody(request, BinSchema), inventoryActorOf(request, session)) }),
);
