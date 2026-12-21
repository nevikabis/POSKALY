import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { reverseAdvanceRecovery } from "@/lib/hr/advances";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { AdvanceReverseSchema } from "@/lib/hr/pay-schemas";

/** POST /api/hr/advances/{id}/recoveries/{recoveryId}/reverse — a cash repayment or a write-off undone (a pay run's, only by voiding that pay run). */
export const POST = withApi<{ id: string; recoveryId: string }>(
  {
    auth: "user",
    permission: ["hr.run_payroll", "accounting.reverse"],
    permissionMode: "all",
    rateLimit: { action: "hr:advances:recovery-reverse", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.advances.recovery-reverse", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, AdvanceReverseSchema);
    return successResponse({ advance: await reverseAdvanceRecovery(params.id, params.recoveryId, body, accountingActorOf(request, session)) });
  },
);
