import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { dueReminderResults } from "@/lib/marketing/campaign-results";
import { segmentViewerOf } from "@/lib/marketing/segments";
import { normalizeNotificationSettings } from "@/lib/settings/sections/notifications";
import { getSettingsLean } from "@/lib/settings/settings-store";

const day = z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a day")]);
const QuerySchema = z.object({ from: day.optional(), to: day.optional() });

/**
 * GET /api/marketing/automations/due-reminders[?from=&to=] — the "Due
 * reminders" row of Campaigns → Automatic (docs/CRM_PLAN.md P27): how the
 * reminders are set (Settings → Notifications keeps them; this only reads)
 * and what they came to in the period: the customers reached, by step, and
 * for whoever may read customers' dues, who paid within 7 days and how much.
 * Reading only.
 */
export const GET = withApi(
  { auth: "user", permission: "marketing.view", rateLimit: { action: "marketing:automations:due-reminders", preset: "lenient" } },
  async ({ request, session }) => {
    const { from, to } = validateQuery(request, QuerySchema);
    const settings = await getSettingsLean();
    const config = normalizeNotificationSettings((settings as { notifications?: unknown }).notifications);
    const results = await dueReminderResults(segmentViewerOf(session.user), { from, to });
    return successResponse({
      today: businessDay(new Date(), resolveTimeZone(settings.general?.timezone)),
      setup: {
        channels: config.customers.dueReminder,
        steps: config.customerDueSteps,
        repeatDays: config.customerDueRepeatDays,
        minAmount: config.customerDueMinAmount,
        followUpTask: config.customerDueFollowUpTask,
      },
      results,
    });
  },
);
