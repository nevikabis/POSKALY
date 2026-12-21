import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { reverseAdvance } from "@/lib/hr/advances";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { AdvanceReverseSchema } from "@/lib/hr/pay-schemas";

/** POST /api/hr/advances/{id}/reverse — an advance given by mistake, reversed (dated now) while nothing is taken back on it. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["hr.run_payroll", "accounting.reverse"],
    permissionMode: "all",
    rateLimit: { action: "hr:advances:reverse", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.advances.reverse", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, AdvanceReverseSchema);
    return successResponse({ advance: await reverseAdvance(params.id, body, accountingActorOf(request, session)) });
  },
);
