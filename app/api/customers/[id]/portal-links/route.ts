import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { revokePortalLinks } from "@/lib/customers/portal";

type Params = { id: string };

/**
 * DELETE /api/customers/:id/portal-links — "Revoke old links" (CRM 2 P45):
 * every link to the customer's own page sent so far stops working; the next
 * receipt or message carries a new one. In the activity log.
 */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customers:portal-revoke", preset: "moderate" },
    idempotency: { routeId: "customers.portalRevoke" },
    // A demo keeps its links: revoking is undone by nothing.
    demo: "block-mutations",
  },
  async ({ request, params, session }) => successResponse(await revokePortalLinks(params.id, { audit: createAuditContext(request, session) })),
);
