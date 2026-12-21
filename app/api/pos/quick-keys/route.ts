import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { readQuickKeys, saveQuickKeys } from "@/lib/pos/quick-keys";
import { loadTillRegister } from "@/lib/pos/register-session";
import { MAX_QUICK_KEYS } from "@/lib/settings/sections/pos";

/** GET /api/pos/quick-keys?registerId= — the till's Favourites as products this register may sell, and whether the operator may change them. */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:quick-keys", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const registerId = new URL(request.url).searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    const { locationId } = await loadTillRegister(registerId, actor.operator);
    return successResponse(await readQuickKeys(actor.operator, locationId));
  },
);

const SaveSchema = z.object({
  registerId: z.string().max(64),
  productIds: z.array(z.string().max(64)).max(MAX_QUICK_KEYS),
});

/** PUT /api/pos/quick-keys — replace the business's quick keys, in order (`settings.pos` on the operator, from every branch). */
export const PUT = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:quick-keys:write", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, SaveSchema);
    const { locationId } = await loadTillRegister(body.registerId, actor.operator);
    return successResponse({ productIds: await saveQuickKeys(actor.operator, locationId, body.productIds, actor.audit) });
  },
);
