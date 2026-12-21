import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { posActorOf } from "@/lib/pos/pos-actor";
import { buildPOSSnapshot } from "@/lib/pos/pos-snapshot";

/**
 * GET /api/pos/snapshot?registerId= — the tax tables, the selling settings,
 * the receipt template, the tender kinds, the quick keys and the recent
 * customers the till keeps for offline selling (lib/pos/pos-snapshot.ts).
 * Its success is also the till's evidence that the session still stands.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:snapshot", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const registerId = new URL(request.url).searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    return successResponse(await buildPOSSnapshot(registerId, actor.operator));
  },
);
