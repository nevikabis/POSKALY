import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { deleteCommissionRule, updateCommissionRule } from "@/lib/hr/commission-rule-store";
import { CommissionRuleSchema } from "@/lib/hr/commission-schemas";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/** PATCH /api/hr/commission-rules/:id — the whole rule again, changed (a last day stops it from then on). */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    demo: "allow",
    rateLimit: { action: "hr:commission-rules:write", preset: "moderate" },
    idempotency: { routeId: "hr.commission-rules.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, CommissionRuleSchema);
    const rule = await updateCommissionRule(params.id, input, {
      userId: session.user.id,
      name: session.user.name ?? null,
      audit: createAuditContext(request, session),
    });
    return successResponse({ rule });
  },
);

/** DELETE /api/hr/commission-rules/:id — the rule gone, for every day it covered (an approved pay run keeps what it paid). */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:commission-rules:write", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await deleteCommissionRule(params.id, { userId: session.user.id, name: session.user.name ?? null, audit: createAuditContext(request, session) });
    return successResponse({ deleted: true });
  },
);
