import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createCommissionRule, listCommissionRules } from "@/lib/hr/commission-rule-store";
import { CommissionRuleSchema } from "@/lib/hr/commission-schemas";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * HR → Payroll → Commission rules (docs/HRM_PLAN.md P28 b): read with
 * `hr.view_pay`, written with `hr.run_payroll`. Managing them is behind the
 * HR switch; the calculation reads them either way (P37).
 */

/** GET /api/hr/commission-rules — every rule, with the names it points at. */
export const GET = withApi({ auth: "user", permission: "hr.view_pay" }, async () => {
  await assertHrOn();
  return successResponse({ rules: await listCommissionRules() });
});

/** POST /api/hr/commission-rules — a new rule. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.run_payroll",
    demo: "allow",
    rateLimit: { action: "hr:commission-rules:write", preset: "moderate" },
    idempotency: { routeId: "hr.commission-rules.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const input = await validateBody(request, CommissionRuleSchema);
    const rule = await createCommissionRule(input, { userId: session.user.id, name: session.user.name ?? null, audit: createAuditContext(request, session) });
    return createdResponse({ rule });
  },
);
