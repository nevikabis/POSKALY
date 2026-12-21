import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { staffActorOf } from "@/lib/access/staff-rules";
import { getStaffMember, updateStaffMember } from "@/lib/access/team-users";
import { auditCommissionRateSet, businessToday, commissionHistory } from "@/lib/hr/commission-rates";
import { CommissionRateSchema } from "@/lib/hr/commission-schemas";

type Params = { id: string };

/**
 * A login's commission rate by day (docs/HRM_PLAN.md P28 a): the Team page's
 * "Commission %" with the day it starts, and its history. It works whatever
 * the HR switch says, so it never asks `assertHrOn`.
 */

/** GET /api/staff/:id/commission — the history (newest first), today's rate and the business's today. */
export const GET = withApi<Params>({ auth: "user", permission: "staff.view" }, async ({ session, params }) => {
  const member = await getStaffMember(staffActorOf(session.user), params.id);
  const [history, today] = await Promise.all([commissionHistory(member.id), businessToday()]);
  return successResponse({ rate: member.commissionRate, history, today });
});

/**
 * POST /api/staff/:id/commission — a rate from a day on (today when not
 * given). A past day needs `confirmBackdated`, and is refused while an
 * approved pay run covers it. Through the Team's own guards
 * (updateStaffMember): nobody but the owner sets their own rate.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "staff.edit",
    demo: "block-mutations",
    rateLimit: { action: "staff:commission", preset: "moderate" },
    idempotency: { routeId: "staff.commission.set" },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, CommissionRateSchema);
    const actor = staffActorOf(session.user);
    const today = await businessToday();
    const { after, commission } = await updateStaffMember(actor, params.id, {
      commissionRate: input.rate,
      commissionFrom: input.effectiveFrom ?? today,
      confirmBackdated: input.confirmBackdated,
    });
    if (commission) await auditCommissionRateSet(createAuditContext(request, session), after, commission);
    return successResponse({ user: after, rate: after.commissionRate, history: await commissionHistory(after.id), today });
  },
);
