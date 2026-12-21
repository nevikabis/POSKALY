import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadSession, registerSessionTotals, seesExpectedCash, sessionRef } from "@/lib/pos/register-session";
import { registerSessionView } from "@/lib/pos/register-session-dto";

/**
 * GET /api/pos/registers/session/[id] — a drawer's report: running totals
 * while open (X), the figures written down at closing once closed (Z).
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:registers", preset: "lenient" } },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const found = await loadSession(sessionRef(params.id), actor.viewer.scope);
    return successResponse(await registerSessionView(found, found.status === "open" && (await seesExpectedCash(actor.operator)) ? await registerSessionTotals(found) : null));
  },
);
