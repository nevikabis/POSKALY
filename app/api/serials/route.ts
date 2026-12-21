import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { inventoryActorOf, inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { MAX_SERIALS_PER_LINE, SerialEntrySchema } from "@/lib/inventory/serial-rules";
import { registerSerials, searchSerials } from "@/lib/inventory/serials";

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

const SerialSearchSchema = z.object({
  q: z.string().trim().min(1, "Type a serial number").max(160),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

const RegisterSerialsSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  locationId: recordId,
  serials: z.array(SerialEntrySchema).min(1, "Scan at least one serial number").max(MAX_SERIALS_PER_LINE),
});

/**
 * GET /api/serials?q= — CRM 2 P37: the units whose serial number (or a
 * phone's second IMEI) is the one typed, or starts with it, each with its
 * whole history: bought from whom and when, sold to whom and when, and its
 * warranty's last day. Units at the caller's branches.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:serials:search", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, SerialSearchSchema);
    return successResponse({ items: await searchSerials(query.q, inventoryViewerOf(session.user), { limit: query.limit }) });
  },
);

/**
 * POST /api/serials — gives serial numbers to units a branch already holds
 * (on hand before Track serials was turned on). No stock moves; at most as
 * many as the branch holds without one.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "inventory.adjust",
    rateLimit: { action: "inventory:serials:register", preset: "moderate" },
    idempotency: { routeId: "inventory.serials.register" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, RegisterSerialsSchema);
    return createdResponse(await registerSerials(input, inventoryActorOf(request, session)));
  },
);
