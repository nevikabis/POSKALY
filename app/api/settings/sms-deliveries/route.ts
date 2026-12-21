import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import {
  DeliveryLogQuerySchema,
  ResendFailedSchema,
  listSmsDeliveries,
  queueFailedSmsDeliveries,
} from "@/lib/notifications/delivery-logs";

/**
 * GET /api/settings/sms-deliveries — the SMS delivery log (Settings → SMS →
 * Delivery log). `range` and `search` pick the rows; `group` (sent, failed,
 * waiting) is the tab, and the tab counts are over the range and search.
 */
export const GET = withApi({ auth: "user", permission: "settings.sms" }, async ({ request }) =>
  successResponse(await listSmsDeliveries(validateQuery(request, DeliveryLogQuerySchema))),
);

/**
 * POST /api/settings/sms-deliveries — "Resend all failed": queue the failed
 * texts for the retry job. Every resent text is billed again, so it is refused
 * on a demo; and until the SMS sender is verified it answers 409 and queues
 * nothing.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.sms",
    demo: "block-mutations",
    rateLimit: { action: "settings:sms-deliveries:retry-failed", preset: "moderate" },
  },
  async ({ request }) => {
    const input = await validateBody(request, ResendFailedSchema);
    const queued = await queueFailedSmsDeliveries(input);
    return successResponse(
      { queued },
      `${queued} failed text${queued === 1 ? "" : "s"} queued to be sent again.`,
    );
  },
);
