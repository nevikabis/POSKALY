import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateOptionalBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { clearSerialFlag } from "@/lib/inventory/serials";

const UnflagSchema = z.object({ note: z.string().trim().max(300).optional() });

/** POST /api/serials/{id}/unflag — CRM 2 P36: a manager has checked a flagged unit; the flag comes off and its history says so. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.adjust",
    rateLimit: { action: "inventory:serials:unflag", preset: "moderate" },
    idempotency: { routeId: "inventory.serials.unflag" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateOptionalBody(request, UnflagSchema);
    await clearSerialFlag(params.id, note, inventoryActorOf(request, session));
    return successResponse({ unflagged: true });
  },
);
