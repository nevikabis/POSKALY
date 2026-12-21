import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { cancelStuckEmailDeliveries, getEmailQueueHealth } from "@/lib/email/email-queue";

/**
 * GET /api/settings/email-queue — the outbox as Settings → Email needs it:
 * emails stuck waiting for the retry job, whether that job runs, and how the
 * newest email fared.
 *
 * POST — cancel the stuck ones. They stay in the log as cancelled; their
 * bodies are dropped.
 */
export const GET = withApi({ auth: "user", permission: "settings.email" }, async () =>
  successResponse(await getEmailQueueHealth()),
);

export const POST = withApi(
  { auth: "user", permission: "settings.email", demo: "block-mutations" },
  async () => {
    const cancelled = await cancelStuckEmailDeliveries();
    return successResponse({ cancelled }, `Cancelled ${cancelled} waiting emails`);
  },
);
