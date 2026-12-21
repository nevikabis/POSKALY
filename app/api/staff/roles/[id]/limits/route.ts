import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { MAX_LIMIT_AMOUNT } from "@/lib/access/role-limits";
import { getRoleLimits, updateRoleLimits } from "@/lib/access/role-limits-service";
import { staffActorOf } from "@/lib/access/staff-rules";

type Params = { id: string };

const percent = z.number().min(0, "A limit cannot be negative").max(100, "A share cannot be over 100%").nullable().optional();
const amount = z.number().min(0, "A limit cannot be negative").max(MAX_LIMIT_AMOUNT, "That limit is too large").nullable().optional();

const RoleLimitsSchema = z.object({
  limits: z.object({
    maxDiscountPercent: percent,
    maxRefundAmount: amount,
    maxCashOutAmount: amount,
    maxPriceChangePercent: percent,
  }),
  /** The version the editor loaded: a save over someone else's is refused. */
  expectedVersion: z.iso.datetime().nullable().optional(),
});

/** GET /api/staff/roles/:id/limits — the role's till limits, the defaults and the editor's own (roles review 11). */
export const GET = withApi<Params>(
  { auth: "user", permission: "staff.manage_roles" },
  async ({ session, params }) => successResponse({ limits: await getRoleLimits(staffActorOf(session.user), params.id) }),
);

/**
 * PUT /api/staff/roles/:id/limits — set the role's till limits: max discount
 * per sale, refund per return, cash-out per movement, price change from the
 * line's own price. An empty one is the business default (the discount cap of
 * Settings → POS) or no limit. The server holds sales, returns and cash
 * movements to them; a manager's PIN approves past them at the till.
 */
export const PUT = withApi<Params>(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:limits", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, RoleLimitsSchema);
    const limits = await updateRoleLimits(staffActorOf(session.user), params.id, input, createAuditContext(request, session));
    return successResponse({ limits });
  },
);
