import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { importVariablePayCsv } from "@/lib/hr/variable-pay";
import { VariablePayImportSchema } from "@/lib/hr/variable-pay-schemas";

/**
 * POST /api/hr/variable-pay/import — a CSV of hand-given variable pay (code,
 * type, day, quantity, amount; `hr.manage_variable_pay`). `dryRun` checks it
 * and answers each row with its problem; without it, every row goes in or
 * none does (422 `VARIABLE_PAY_IMPORT_INVALID`).
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_variable_pay",
    rateLimit: { action: "hr:variable-pay:import", preset: "moderate" },
    // Demo (P38): a bulk import.
    demo: "block-mutations",
    idempotency: { routeId: "hr.variable_pay.import", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const body = await validateBody(request, VariablePayImportSchema);
    return successResponse(await importVariablePayCsv(hrActorOf(request, session), body));
  },
);
