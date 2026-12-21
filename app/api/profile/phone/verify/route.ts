import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { ApiError, RateLimitError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { resolveClientIp } from "@/lib/api/client-ip";
import { confirmVerificationCode, sendVerificationCode } from "@/lib/auth/phone-recovery";
import { isRecentSignIn, RECENT_SIGN_IN_MESSAGE } from "@/lib/auth/recent-sign-in";
import { maskPhoneNumber } from "@/lib/sms/phone";

/** A refusal with a stable code the card translates. */
function refuse(status: number, code: string, message: string) {
  return new ApiError(message, status, code);
}

const VerifySchema = z.object({
  /** Absent: text a code to the saved number. Present: the code typed back. */
  code: z.string().trim().min(1).max(20).optional(),
});

/**
 * POST /api/profile/phone/verify — G8: prove the saved number so it can be
 * used for password recovery. Only the person themselves, from a sign-in in
 * the last ten minutes: a session someone took over must not be able to add
 * a way back in of its own.
 *
 * The refusals carry a `code` so the card words them in its language.
 */
export const POST = withApi(
  {
    auth: "user",
    demo: "block-mutations",
    rateLimit: { action: "profile:phone-verify", preset: "strict" },
  },
  async ({ request, session }) => {
    const { code } = await validateBody(request, VerifySchema);
    if (!isRecentSignIn(session.session.createdAt)) {
      throw refuse(409, "RECENT_SIGN_IN_REQUIRED", RECENT_SIGN_IN_MESSAGE);
    }

    if (!code) {
      const sent = await sendVerificationCode({ userId: session.user.id, ip: resolveClientIp(request.headers) });
      if (sent.ok) return successResponse({ status: "sent", phone: maskPhoneNumber(sent.phone) });
      const { refusal } = sent;
      switch (refusal.reason) {
        case "too_soon":
          throw new RateLimitError("Wait a minute before asking for another code.", Math.ceil(refusal.retryAfterMs / 1000));
        case "too_many":
          throw new RateLimitError("Three codes went out in the last hour. Try again later.", 3600);
        case "no_phone":
          throw refuse(400, "NO_PHONE", "Save a mobile number first.");
        case "destination":
          throw refusal.problem === "country"
            ? refuse(400, "PHONE_COUNTRY_NOT_ALLOWED", "Codes can't be texted to this country. Ask your administrator.")
            : refuse(400, "PHONE_NOT_MOBILE", "Codes can be texted only to a mobile number.");
        case "daily_cap":
          throw refuse(409, "SMS_DAILY_CAP", "No more codes by text today. Try again tomorrow.");
        case "unavailable":
          throw refuse(409, "PASSWORD_RESET_SMS_UNAVAILABLE", "Password recovery by text is not switched on.");
        default:
          throw refuse(502, "SMS_SEND_FAILED", "The code could not be sent. Try again in a few minutes.");
      }
    }

    const confirmed = await confirmVerificationCode({ userId: session.user.id, code });
    if (!confirmed.ok) {
      if (confirmed.reason === "taken") {
        throw refuse(409, "PHONE_TAKEN", "This number is already the recovery number of another account.");
      }
      throw refuse(400, "INVALID_CODE", "That code is not right, or it has expired. Ask for a new one.");
    }
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "user",
      resourceId: session.user.id,
      resourceName: session.user.email,
      changes: {
        fields: ["phoneVerified"],
        summary: `Verified ${maskPhoneNumber(confirmed.phone)} for password recovery`,
      },
    });
    return successResponse({ status: "verified", phone: confirmed.phone });
  },
);
