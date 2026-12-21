import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { resendSmsDelivery } from "@/lib/notifications/delivery-logs";

/**
 * POST /api/settings/sms-deliveries/[id]/retry — send one failed text again
 * now. 409 while the SMS sender is not verified (nothing is queued) and for a
 * text that went out or is going out; 502 with Twilio's reason when the new
 * attempt is refused.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "settings.sms",
    // Reaches Twilio and is billed.
    demo: "block-mutations",
    rateLimit: { action: "settings:sms-deliveries:retry", preset: "moderate" },
  },
  async ({ params }) => {
    const result = await resendSmsDelivery(params.id);
    if (result.sent) return successResponse({ status: "sent" }, "Text sent.");
    return NextResponse.json(
      { success: false, message: result.error || "The text could not be sent; see the delivery log." },
      { status: 502 },
    );
  },
);
