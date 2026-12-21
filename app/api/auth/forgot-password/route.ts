import { NextRequest, NextResponse } from "next/server";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { PROFILE_DEMO_MODE_MESSAGE } from "@/lib/demo-mode-shared";
import { checkRateLimit, rateLimitPresets } from "@/lib/rate-limit";
import { resolveClientIp } from "@/lib/api/client-ip";
import { handleApiError, RateLimitError } from "@/lib/api/errors";
import { rateLimitMessage } from "@/lib/api/rate-limit-message";
import { afterResponse } from "@/lib/after-response";
import { emailDeliveryReady } from "@/lib/auth/email-access";
import { sendPasswordResetLink } from "@/lib/auth/reset-link";
import { LOCALE_COOKIE_NAME } from "@/lib/i18n/locale-prefix";
import {
  PASSWORD_RESET_EMAIL_UNAVAILABLE,
  PASSWORD_RESET_EMAIL_UNAVAILABLE_MESSAGE,
} from "@/lib/auth/password-reset-by-email";
import * as z from "zod";

const ForgotPasswordSchema = z.object({
  email: z.string().email("Invalid email address"),
});

/** The one answer, whether or not the address has an account. */
const SENT_IF_REGISTERED =
  "If an account with that email exists, a password reset link has been sent.";

/** The standard refusal, worded in the page's language with the wait in it. */
async function tooManyRequests(request: NextRequest, resetIn: number) {
  return handleApiError(
    new RateLimitError(await rateLimitMessage(request, resetIn), resetIn),
  );
}

/**
 * POST /api/auth/forgot-password
 * Request a password reset email
 *
 * The account lookup and the email happen after the answer is sent, so the
 * answer takes as long for an address with an account as for one without —
 * a reply that came back slower when a reset was mailed said the address was
 * registered.
 */
export async function POST(request: NextRequest) {
  // Demo: the demo logins are shared, and a reset email reaches outside the demo.
  const demoRefusal = getDemoModeMutationResponse({ message: PROFILE_DEMO_MODE_MESSAGE });
  if (demoRefusal) return demoRefusal;
  try {
    const body = await request.json();

    // Validate input
    const result = ForgotPasswordSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        { success: false, message: "Invalid email address" },
        { status: 400 },
      );
    }

    // One address however it is capitalised: `Owner@Shop.test` and
    // `owner@shop.test` are the same account, and used to be two limits.
    const email = result.data.email.trim().toLowerCase();

    const perAddress = await checkRateLimit(
      `forgot-password:${email}`,
      rateLimitPresets.strict,
    );
    if (!perAddress.allowed) return tooManyRequests(request, perAddress.resetIn);

    // And one sender however many addresses they try.
    const ip = resolveClientIp(request.headers);
    if (ip) {
      const perSender = await checkRateLimit(
        `forgot-password-ip:${ip}`,
        rateLimitPresets.moderate,
      );
      if (!perSender.allowed) return tooManyRequests(request, perSender.resetIn);
    }

    // No email set up: nothing would go out, so say so rather than "sent".
    // The same answer for every address, account or not: it is about the
    // store. A send that fails once email IS set up keeps the answer below;
    // only the outbox and its delivery log hear about it.
    if (!(await emailDeliveryReady())) {
      return NextResponse.json(
        {
          success: false,
          code: PASSWORD_RESET_EMAIL_UNAVAILABLE,
          message: PASSWORD_RESET_EMAIL_UNAVAILABLE_MESSAGE,
        },
        { status: 409 },
      );
    }

    // The link opens in the language of the page that asked for it: the page
    // keeps the locale cookie on its own language (LocaleCookieSync).
    const locale = request.cookies.get(LOCALE_COOKIE_NAME)?.value ?? null;
    afterResponse(() => sendPasswordResetLink(email, locale));

    return NextResponse.json({ success: true, message: SENT_IF_REGISTERED });
  } catch (error) {
    console.error("Forgot password error:", error);
    return NextResponse.json(
      { success: false, message: "An error occurred. Please try again." },
      { status: 500 },
    );
  }
}
