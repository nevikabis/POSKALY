import { NextRequest, NextResponse } from "next/server";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { PROFILE_DEMO_MODE_MESSAGE } from "@/lib/demo-mode-shared";
import { checkRateLimit, rateLimitPresets } from "@/lib/rate-limit";
import * as z from "zod";
import { getActivePasswordPolicy } from "@/lib/auth/auth";
import { handleApiError, RateLimitError } from "@/lib/api/errors";
import {
  checkPasswordPolicyDetailed,
  normalizePasswordPolicy,
} from "@/lib/auth/password-policy";
import { passwordContextFor } from "@/lib/auth/password-context";
import { inspectAccountAccessToken } from "@/lib/auth/account-access-token";
import { resetPasswordWithToken } from "@/lib/auth/reset-password";

const ResetPasswordSchema = z.object({
  token: z.string().min(1, "Token is required"),
  // Length and complexity are the admin's rules, applied below (with the
  // floor), so raising the policy cannot be sidestepped by resetting. A
  // minimum here answered first, without a code, so a short password was
  // refused in English only (G5).
  password: z.string(),
});

/**
 * POST /api/auth/reset-password
 * Reset password using token from email
 */
export async function POST(request: NextRequest) {
  // Demo: the demo logins are shared; nobody may set their password.
  const demoRefusal = getDemoModeMutationResponse({ message: PROFILE_DEMO_MODE_MESSAGE });
  if (demoRefusal) return demoRefusal;
  try {
    const body = await request.json();

    // Validate input
    const result = ResetPasswordSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          message: result.error.issues[0]?.message || "Invalid input",
        },
        { status: 400 },
      );
    }

    const { token, password } = result.data;

    const policyProblem = checkPasswordPolicyDetailed(
      password,
      // Normalized again so the floor holds whatever the policy says.
      normalizePasswordPolicy(await getActivePasswordPolicy()),
      await passwordContextFor({ resetToken: token }),
    );
    if (policyProblem) {
      // G5: the code and its numbers too, so the page says it in its own
      // language; the English message stays for any older caller.
      return NextResponse.json(
        {
          success: false,
          message: policyProblem.message,
          code: policyProblem.code,
          ...(policyProblem.params ? { params: policyProblem.params } : {}),
        },
        { status: 400 },
      );
    }

    // Rate limit by token. Every attempt that gets this far spends the link
    // or finds it unusable, so the way on is a new link, not a wait.
    const rateLimit = await checkRateLimit(
      `reset-password:${token}`,
      rateLimitPresets.veryStrict,
    );
    if (!rateLimit.allowed) {
      return handleApiError(
        new RateLimitError(
          "Too many attempts. Please request a new password reset link.",
          rateLimit.resetIn,
        ),
      );
    }

    const outcome = await resetPasswordWithToken({ token, password, request });

    if (outcome === "invalid_token") {
      return NextResponse.json(
        {
          success: false,
          message: "Invalid or expired reset link. Please request a new one.",
        },
        { status: 400 },
      );
    }

    if (outcome === "user_not_found") {
      return NextResponse.json(
        { success: false, message: "User not found" },
        { status: 404 },
      );
    }

    // A suspended account gets no way back in through an emailed link, one
    // sent before the suspension included. The link is spent either way.
    if (outcome === "suspended") {
      return NextResponse.json(
        {
          success: false,
          message: "Your account has been suspended. Contact your administrator.",
        },
        { status: 403 },
      );
    }

    return NextResponse.json({
      success: true,
      message:
        "Password reset successfully. You can now log in with your new password.",
    });
  } catch (error) {
    console.error("Reset password error:", error);
    return NextResponse.json(
      { success: false, message: "An error occurred. Please try again." },
      { status: 500 },
    );
  }
}

/**
 * GET /api/auth/reset-password
 * Verify if a reset token is still valid
 *
 * Kept for a reset page opened before the check moved to
 * POST /api/auth/reset-password/check, which keeps the token out of the
 * query string — and so out of every access log the request passes.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get("token");

    if (!token) {
      return NextResponse.json(
        { success: false, valid: false, message: "Token is required" },
        { status: 400 },
      );
    }

    // Verify token without marking as used
    const check = await inspectAccountAccessToken(token);

    return NextResponse.json({
      success: true,
      ...check,
      message: check.valid ? "Token is valid" : "Token is invalid or expired",
    });
  } catch (error) {
    console.error("Verify reset token error:", error);
    return NextResponse.json(
      { success: false, valid: false, message: "An error occurred" },
      { status: 500 },
    );
  }
}
