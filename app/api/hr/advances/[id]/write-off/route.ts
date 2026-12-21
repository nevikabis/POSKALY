import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { writeOffAdvance } from "@/lib/hr/advances";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { AdvanceWriteOffSchema } from "@/lib/hr/pay-schemas";

/** POST /api/hr/advances/{id}/write-off — what is left (or part of it) given up, to Bad debts, with a reason. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["hr.run_payroll", "accounting.reverse"],
    permissionMode: "all",
    rateLimit: { action: "hr:advances:write-off", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.advances.write-off", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, AdvanceWriteOffSchema);
    const advance = await writeOffAdvance(params.id, { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return successResponse({ advance });
  },
);
