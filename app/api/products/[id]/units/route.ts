import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { MAX_PACK_UNITS } from "@/lib/pack-units/pack-unit-rules";
import { readProductPackUnits, saveProductPackUnits } from "@/lib/pack-units/pack-unit-store";

const Id = z.string().regex(/^[a-f0-9]{24}$/i);

const PackUnitsSchema = z.object({
  /** The packs' version (ms) the change was made against; 412 when they were written since. */
  version: z.number().int().min(0).nullable().optional(),
  units: z
    .array(
      z.object({
        id: Id.nullable().optional(),
        variantId: Id.nullable().optional(),
        unitId: z.string().max(64),
        factor: z.number().finite(),
        barcode: z.string().max(120).nullable().optional(),
        price: z.number().finite().min(0).nullable().optional(),
        buy: z.boolean().nullable().optional(),
        sell: z.boolean().nullable().optional(),
        defaultBuy: z.boolean().nullable().optional(),
      }),
    )
    .max(MAX_PACK_UNITS),
});

/**
 * Posmic CG-37 (D-490): GET /api/products/{id}/units — a product's pack units as the product editor's Units card reads them
 * (lib/pack-units/pack-unit-store.ts).
 */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "products.view" }, async ({ params }) => {
  return successResponse(await readProductPackUnits(params.id));
});

/**
 * Posmic CG-37 (D-490): PUT /api/products/{id}/units — replaces the product's packs whole (an empty list: none), pinned to the
 * version read.
 */
export const PUT = withApi<{ id: string }>(
  { auth: "user", permission: "products.edit", rateLimit: { action: "products:units", preset: "moderate" } },
  async ({ request, params, session }) => {
    const body = await validateBody(request, PackUnitsSchema);
    return successResponse(await saveProductPackUnits(params.id, body, { audit: createAuditContext(request, session) }));
  },
);
