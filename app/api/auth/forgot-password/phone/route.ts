import { NextRequest, NextResponse } from "next/server";
import * as z from "zod";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { PROFILE_DEMO_MODE_MESSAGE } from "@/lib/demo-mode-shared";
import { checkRateLimit, rateLimitPresets } from "@/lib/rate-limit";
import { resolveClientIp } from "@/lib/api/client-ip";
import { handleApiError, RateLimitError } from "@/lib/api/errors";
import { rateLimitMessage } from "@/lib/api/rate-limit-message";
import { afterResponse } from "@/lib/after-response";
import { LOCALE_COOKIE_NAME } from "@/lib/i18n/locale-prefix";
import { smsRecoveryNumber } from "@/lib/auth/access-channels";
import { sendRecoveryCode } from "@/lib/auth/phone-recovery";
import {
  PASSWORD_RESET_SMS_UNAVAILABLE,
  PASSWORD_RESET_SMS_UNAVAILABLE_MESSAGE,
  SMS_CODE_SENT_IF_REGISTERED,
} from "@/lib/auth/password-reset-by-sms";

const Schema = z.object({
  phone: z.string().trim().min(3).max(40),
  /** ISO-2 picked beside the field, for a number typed without its code. */
  country: z.string().trim().max(2).optional(),
});

async function tooManyRequests(request: NextRequest, resetIn: number) {
  return handleApiError(new RateLimitError(await rateLimitMessage(request, resetIn), resetIn));
}

/**
 * POST /api/auth/forgot-password/phone — G8: text a recovery code.
 *
 * The same answer whether or not the number has an account, and the lookup
 * and the text happen after it is sent, so neither the words nor the time
 * say which numbers are registered. A number no account verified gets no
 * text at all, so the form cannot be used to send texts to anyone.
 */
export async function POST(request: NextRequest) {
  const demoRefusal = getDemoModeMutationResponse({ message: PROFILE_DEMO_MODE_MESSAGE });
  if (demoRefusal) return demoRefusal;
  try {
    const parsed = Schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, code: "INVALID_PHONE", message: "Enter the number with its country code, or pick the country." },
        { status: 400 },
      );
    }

    const recovery = await smsRecoveryNumber(parsed.data.phone, parsed.data.country);
    if (!recovery) {
      return NextResponse.json(
        { success: false, code: PASSWORD_RESET_SMS_UNAVAILABLE, message: PASSWORD_RESET_SMS_UNAVAILABLE_MESSAGE },
        { status: 409 },
      );
    }
    // A malformed number is about what was typed, not about an account.
    const { phone } = recovery;
    if (!phone) {
      return NextResponse.json(
        { success: false, code: "INVALID_PHONE", message: "Enter the number with its country code, or pick the country." },
        { status: 400 },
      );
    }

    const perNumber = await checkRateLimit(`forgot-password-phone:${phone}`, rateLimitPresets.strict);
    if (!perNumber.allowed) return tooManyRequests(request, perNumber.resetIn);
    const ip = resolveClientIp(request.headers);
    if (ip) {
      const perSender = await checkRateLimit(`forgot-password-phone-ip:${ip}`, rateLimitPresets.strict);
      if (!perSender.allowed) return tooManyRequests(request, perSender.resetIn);
    }

    const locale = request.cookies.get(LOCALE_COOKIE_NAME)?.value ?? null;
    afterResponse(() => sendRecoveryCode({ phone, ip, locale }));

    return NextResponse.json({ success: true, message: SMS_CODE_SENT_IF_REGISTERED, phone });
  } catch (error) {
    console.error("Forgot password by phone error:", error);
    return NextResponse.json({ success: false, message: "An error occurred. Please try again." }, { status: 500 });
  }
}
