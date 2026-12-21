import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { resendEmailDelivery } from "@/lib/notifications/delivery-logs";

/**
 * POST /api/settings/email-deliveries/[id]/retry — send one failed email
 * again now. A sent email keeps no content, so only a failed (or still
 * retrying) one can be resent; 409 otherwise, and while no mail server is set
 * up. 502 when the mail server refused the new attempt, with its reason.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "settings.email",
    demo: "block-mutations",
    rateLimit: { action: "settings:email-deliveries:retry", preset: "moderate" },
  },
  async ({ params }) => {
    const result = await resendEmailDelivery(params.id);
    if (result.sent) return successResponse({ status: "sent" }, "Email sent.");
    return NextResponse.json(
      { success: false, message: result.error || "The email could not be sent; see the delivery log." },
      { status: 502 },
    );
  },
);
