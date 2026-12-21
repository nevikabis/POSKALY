import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { confirmMyOfflineEntries, MyConfirmSchema } from "@/lib/hr/my-work";

/**
 * POST /api/my-work/hours/confirm — the signed-in person confirms their own
 * offline clock-ins with their clock PIN (docs/HRM_PLAN.md P11, P32): the
 * till's check, five wrong tries lock it for five minutes. Only their own
 * entries, still unconfirmed and not paid yet, are touched.
 */
export const POST = withApi(
  // Demo (P38): allowed, as confirming at the till is.
  { auth: "user", demo: "allow", rateLimit: { action: "my-work:hours:confirm", preset: "moderate" } },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, MyConfirmSchema);
    return successResponse(await confirmMyOfflineEntries(session.user.id, body));
  },
);
