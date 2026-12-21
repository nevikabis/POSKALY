import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { posActorOf } from "@/lib/pos/pos-actor";
import { lastCarryOver, loadTillRegister } from "@/lib/pos/register-session";

/**
 * GET /api/pos/registers/session/carry-over?registerId= — what this
 * register's last shift left in the drawer (shift R3), or null: the till
 * fills the next float with it and asks why when the count differs.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:registers", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const registerId = new URL(request.url).searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    await loadTillRegister(registerId, actor.operator);
    return successResponse(await lastCarryOver(registerId));
  },
);
