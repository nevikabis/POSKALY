import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { confirmOwnOfflineEntries } from "@/lib/hr/time-clock";
import { resolvePosOperator } from "@/lib/pos/operator";
import { loadTillRegister } from "@/lib/pos/register-session";

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

const ConfirmSchema = z.object({
  employeeId: recordId,
  pin: z.string().min(1).max(16),
  registerId: recordId,
  entryIds: z.array(recordId).max(50),
});

/**
 * POST /api/hr/clock/confirm — a person confirms their own offline clock
 * entries with their PIN, at the till (docs/HRM_PLAN.md P11). Only their own
 * entries still unconfirmed are touched; payroll counts them from then on.
 * A manager confirms the rest on the timesheet (W2-A).
 */
export const POST = withApi(
  // Demo (P38): allowed, as clocking in is.
  { auth: "user", permission: "pos.access", demo: "allow", rateLimit: { action: "hr:clock:confirm", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ConfirmSchema);
    const operator = await resolvePosOperator(session.user, request.cookies);
    await loadTillRegister(body.registerId, operator);
    const result = await confirmOwnOfflineEntries({
      employeeId: body.employeeId,
      pin: body.pin,
      entryIds: body.entryIds,
    });
    return successResponse(result);
  },
);
