import { NextRequest, NextResponse } from "next/server";
import * as z from "zod";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { PROFILE_DEMO_MODE_MESSAGE } from "@/lib/demo-mode-shared";
import { checkRateLimit } from "@/lib/rate-limit";
import { resolveClientIp } from "@/lib/api/client-ip";
import { handleApiError, RateLimitError } from "@/lib/api/errors";
import { rateLimitMessage } from "@/lib/api/rate-limit-message";
import { getActivePasswordPolicy } from "@/lib/auth/auth";
import { smsRecoveryNumber } from "@/lib/auth/access-channels";
import { redeemRecoveryCode } from "@/lib/auth/phone-recovery";
import {
  PASSWORD_RESET_SMS_UNAVAILABLE,
  PASSWORD_RESET_SMS_UNAVAILABLE_MESSAGE,
  SMS_CODE_INVALID,
} from "@/lib/auth/password-reset-by-sms";

const Schema = z.object({
  phone: z.string().trim().min(3).max(40),
  country: z.string().trim().max(2).optional(),
  code: z.string().trim().min(1).max(20),
});

/** Codes checked from one address, whatever the numbers: a guessing run stops here too. */
const PER_IP = { windowMs: 15 * 60 * 1000, max: 10 };

/**
 * POST /api/auth/forgot-password/phone/verify — G8: the texted code typed
 * back. A right one buys a ten-minute reset token, returned in the body
 * (never in an address), with the store's password rules; the page then sets
 * the new password through `/api/auth/reset-password` like an emailed link.
 * Anything else gets one answer.
 */
export async function POST(request: NextRequest) {
  const demoRefusal = getDemoModeMutationResponse({ message: PROFILE_DEMO_MODE_MESSAGE });
  if (demoRefusal) return demoRefusal;
  try {
    const parsed = Schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ success: false, message: SMS_CODE_INVALID }, { status: 400 });
    }
    const recovery = await smsRecoveryNumber(parsed.data.phone, parsed.data.country);
    if (!recovery) {
      return NextResponse.json(
        { success: false, code: PASSWORD_RESET_SMS_UNAVAILABLE, message: PASSWORD_RESET_SMS_UNAVAILABLE_MESSAGE },
        { status: 409 },
      );
    }

    const ip = resolveClientIp(request.headers);
    if (ip) {
      const limit = await checkRateLimit(`forgot-password-phone-verify-ip:${ip}`, PER_IP);
      if (!limit.allowed) {
        return handleApiError(new RateLimitError(await rateLimitMessage(request, limit.resetIn), limit.resetIn));
      }
    }

    const { phone } = recovery;
    const redeemed = phone ? await redeemRecoveryCode({ phone, code: parsed.data.code }) : null;
    if (!redeemed) {
      return NextResponse.json({ success: false, code: "INVALID_CODE", message: SMS_CODE_INVALID }, { status: 400 });
    }
    return NextResponse.json({ success: true, token: redeemed.token, policy: await getActivePasswordPolicy() });
  } catch (error) {
    console.error("Verify recovery code error:", error);
    return NextResponse.json({ success: false, message: "An error occurred. Please try again." }, { status: 500 });
  }
}
