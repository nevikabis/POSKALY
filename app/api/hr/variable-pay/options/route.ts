import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { variablePayOptions } from "@/lib/hr/variable-pay";

/** GET /api/hr/variable-pay/options — what the variable pay screens choose from: the accounts, the departments, the people. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:variable-pay:read", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    return successResponse(await variablePayOptions(hrActorOf(request, session)));
  },
);
