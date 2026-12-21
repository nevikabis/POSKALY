import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import {
  DeliveryLogQuerySchema,
  ResendFailedSchema,
  listEmailDeliveries,
  queueFailedEmailDeliveries,
} from "@/lib/notifications/delivery-logs";

/**
 * GET /api/settings/email-deliveries — the email delivery log (Settings →
 * Email → Delivery log). `range` and `search` pick the rows; `group` (sent,
 * failed, waiting) is the tab. The counts per tab are taken over the range and
 * search, so they match the table whichever tab is open.
 *
 * The stuck emails' warning and "cancel them" are `/api/settings/email-queue`.
 */
export const GET = withApi({ auth: "user", permission: "settings.email" }, async ({ request }) =>
  successResponse(await listEmailDeliveries(validateQuery(request, DeliveryLogQuerySchema))),
);

/**
 * POST /api/settings/email-deliveries — "Resend all failed": queue the failed
 * emails (picked by `ids`, or every one the log shows by its range and search)
 * for a fresh set of tries by the retry job. Refused while no mail server is
 * set up.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.email",
    demo: "block-mutations",
    rateLimit: { action: "settings:email-deliveries:retry-failed", preset: "moderate" },
  },
  async ({ request }) => {
    const input = await validateBody(request, ResendFailedSchema);
    const queued = await queueFailedEmailDeliveries(input);
    return successResponse(
      { queued },
      `${queued} failed email${queued === 1 ? "" : "s"} queued to be sent again.`,
    );
  },
);
