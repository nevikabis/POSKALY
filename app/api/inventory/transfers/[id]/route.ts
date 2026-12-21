import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf, inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { UpdateTransferSchema } from "@/lib/inventory/inventory-schemas";
import { getTransfer, updateDraftTransfer } from "@/lib/inventory/transfers";

/** GET /api/inventory/transfers/{id} — 404 unless either end is in the caller's branches. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:transfers:read", preset: "lenient" } },
  async ({ params, session }) => successResponse({ transfer: await getTransfer(params.id, inventoryViewerOf(session.user)) }),
);

/** PATCH /api/inventory/transfers/{id} — edits a draft (its branches, lines, reference, note). */
export const PATCH = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.transfer", rateLimit: { action: "inventory:transfers:update", preset: "moderate" } },
  async ({ request, params, session }) => {
    const input = await validateBody(request, UpdateTransferSchema);
    return successResponse({ transfer: await updateDraftTransfer(params.id, input, inventoryActorOf(request, session)) });
  },
);
