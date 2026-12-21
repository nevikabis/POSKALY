import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { closeDrawer } from "@/lib/pos/drawer-actions";
import { posActorOf } from "@/lib/pos/pos-actor";
import { SessionCloseBodySchema } from "@/lib/sales/sale-schemas";

/**
 * POST /api/pos/registers/session/[id]/close — close the drawer with what
 * was counted, tender by tender. The answer is the Z report. A close
 * replayed from the outbox carries the counts; the expected side is worked
 * out here.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:registers", preset: "lenient" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, SessionCloseBodySchema);
    return successResponse(await closeDrawer(params.id, body, actor));
  },
);
