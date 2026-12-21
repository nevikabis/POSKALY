import * as z from "zod";
import { AuthorizationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { readBusinessAddon, setBusinessAddon } from "@/lib/business-type/addons";

/**
 * Posmic D-854, D-855: the add-ons the business's type lets its Owner switch (a restaurant's catering).
 *
 * - GET  /api/business/addons — the add-ons and where they stand (none for most types).
 * - POST /api/business/addons — `{ addon, on }`: the Owner switches one on or off; 400 for one the type does not have.
 *
 * The Owner's alone (posmic's `requireTenantOwner`). Switching off hides the add-on's screens and keeps its data.
 */

const BodySchema = z.object({
  addon: z.string().trim().toLowerCase().min(1).max(32),
  on: z.boolean(),
});

/** The key Settings → Catering, the switch's page, asks for: an account without it is refused at the gate, the Owner check follows. */
const ADDON_KEY = "catering.manage";

function requireOwner(user: { isOwner?: boolean | null }): void {
  if (user.isOwner !== true) throw new AuthorizationError("Only the Owner switches an add-on on or off");
}

export const GET = withApi({ auth: "user", permission: ADDON_KEY, rateLimit: { action: "business:addons", preset: "lenient" } }, async ({ session }) => {
  requireOwner(session.user);
  const catering = await readBusinessAddon("catering");
  return successResponse({ addons: catering ? [catering] : [] });
});

export const POST = withApi(
  { auth: "user", permission: ADDON_KEY, demo: "block-mutations", rateLimit: { action: "business:addons", preset: "strict" } },
  async ({ request, session }) => {
    requireOwner(session.user);
    const body = await validateBody(request, BodySchema);
    return successResponse(await setBusinessAddon(body, createAuditContext(request, session)));
  },
);
