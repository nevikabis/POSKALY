import { NextResponse } from "next/server";
import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { validateBody } from "@/lib/api/validate";
import { runSmsTest } from "@/lib/settings/connection-tests";

const TestSmsSchema = z.object({ to: z.string().trim().min(1).max(40) });

/**
 * POST /api/settings/test-sms
 *
 * Sends one real text through the SAVED configuration — the credentials never
 * come back to the browser, so unsaved edits cannot be tested, and the form
 * asks for a save first. The message goes through the outbox like any other,
 * so Twilio's verdict lands on its row.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.sms",
    // Reaches Twilio and is billed, so it is refused on a demo and throttled
    // like the other test actions.
    demo: "block-mutations",
    rateLimit: { action: "settings:test-sms", preset: "strict" },
  },
  async ({ request }) => {
    const { to } = await validateBody(request, TestSmsSchema);
    const result = await runSmsTest(to);

    if (result.status === "unconfigured") {
      return NextResponse.json(
        {
          success: false,
          message:
            "SMS is not set up yet. Switch it on, save the Twilio credentials and a sender, then try again.",
        },
        { status: 400 },
      );
    }

    if (result.status === "invalid_number") {
      return NextResponse.json(
        {
          success: false,
          message:
            "That is not a valid phone number. Include the country code, e.g. +8801712345678, or set a default country.",
        },
        { status: 400 },
      );
    }

    if (result.status === "failed") {
      return NextResponse.json(
        {
          success: false,
          message:
            result.error ||
            "Twilio did not accept the message.",
        },
        { status: 502 },
      );
    }

    return NextResponse.json({
      success: true,
      message: `Test SMS sent to ${result.phone}.`,
      // The number as it was read, for the settings page to say in its own words.
      data: { to: result.phone },
    });
  },
);
