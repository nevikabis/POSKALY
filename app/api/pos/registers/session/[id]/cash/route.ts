import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { recordDrawerCash } from "@/lib/pos/drawer-actions";
import { posActorOf } from "@/lib/pos/pos-actor";
import { SessionCashBodySchema } from "@/lib/sales/sale-schemas";

/**
 * POST /api/pos/registers/session/[id]/cash — notes into or out of the drawer (`pos.cash_in_out`, a
 * cash-out within the role's limit); idempotent on `requestId`. Past either, `approval` carries a
 * colleague's PIN (roles review 10), and the Activity log names them.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:registers", preset: "lenient" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, SessionCashBodySchema);
    return successResponse(await recordDrawerCash(params.id, body, actor));
  },
);
