import { NextResponse } from "next/server";
import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { runSmtpTest } from "@/lib/settings/connection-tests";

const TestEmailSchema = z.object({ testEmail: z.unknown().optional() });

/**
 * POST /api/settings/test-email
 * Test SMTP configuration by sending a test email
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.email",
    demo: "block-mutations",
    // Every test sends real mail, so it is throttled rather than left to the
    // user's patience.
    rateLimit: { action: "settings:test-email", preset: "strict" },
  },
  async ({ request }) => {
    try {
      const { testEmail } = TestEmailSchema.parse(await request.json());

      if (
        typeof testEmail !== "string" ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail.trim())
      ) {
        return NextResponse.json(
          { success: false, message: "A valid test email address is required" },
          { status: 400 },
        );
      }

      const result = await runSmtpTest(testEmail.trim());

      if (result.status === "unconfigured") {
        return NextResponse.json(
          {
            success: false,
            message:
              "SMTP is not configured. Please fill in the SMTP settings (or set SMTP_* in your environment) first.",
          },
          { status: 400 },
        );
      }

      if (result.status === "failed") {
        // The mail server's own answer (sanitized, as the log keeps it), so
        // the page can show "535 … not accepted" where the user is looking.
        return NextResponse.json(
          {
            success: false,
            message:
              result.error ||
              "SMTP test failed. Check the sanitized delivery log for the provider response.",
          },
          { status: 502 },
        );
      }

      if (result.status === "unverifiable") {
        return NextResponse.json(
          {
            success: false,
            message:
              "SMTP test succeeded, but its configuration could not be verified securely. Configure BETTER_AUTH_SECRET and retry.",
          },
          { status: 500 },
        );
      }

      return NextResponse.json({
        success: true,
        data: { verifiedAt: result.verifiedAt.toISOString() },
        message: result.message,
      });
    } catch (error: unknown) {
      console.error("Failed to run SMTP test:", error);
      return NextResponse.json(
        {
          success: false,
          message: "Failed to run SMTP test. Check the server and sanitized delivery logs.",
        },
        { status: 500 },
      );
    }
  },
);
