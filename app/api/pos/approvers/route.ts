import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { isKnownPermission } from "@/config/permissions.config";
import { listApprovers } from "@/lib/pos/manager-approval";
import { resolvePosOperator } from "@/lib/pos/operator";

const QuerySchema = z.object({
  registerId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id"),
  /** The keys the action needs, comma-separated (from the refusal's `details.permissions`). */
  permissions: z.string().max(400).default(""),
});

/**
 * GET /api/pos/approvers?registerId=&permissions=pos.void — roles review 10:
 * who can approve at this register what the person at the till may not do
 * alone: colleagues with a PIN who work it and hold those keys at its branch,
 * never the person asking. Names only, as the cashier switch shows them; the
 * action itself checks the PIN and the approver's limits.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:operator:read", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, QuerySchema);
    const permissions = query.permissions
      .split(",")
      .map((key) => key.trim())
      .filter(isKnownPermission);
    const operator = await resolvePosOperator(session.user, request.cookies);
    return successResponse({ approvers: await listApprovers({ registerId: query.registerId, permissions, excludeId: operator.id }) });
  },
);
