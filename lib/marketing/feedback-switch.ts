import "server-only";

import { ApiError } from "@/lib/api/errors";
import type { FeedbackAudience } from "@/lib/marketing/marketing-values";
import { feedbackSwitchedOnIn, normalizeMarketingSettings } from "@/lib/settings/sections/marketing";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Settings → Marketing → Feedback (docs/CRM_PLAN.md P46): asking customers
 * how it was the day after a sale, off for a new business, as the coupon and
 * promotion switches (lib/marketing/coupon-switch.ts).
 *
 * Off, no request goes out and the server refuses what needs it
 * (`assertFeedbackOn`). The answers already given stay, on the customer's
 * page and in the report. On, it asks only the customers who agreed to offers
 * on the channel, unless the owner chose everyone (`feedbackAudienceOf`).
 */

export const FEEDBACK_OFF_MESSAGE = "Feedback requests are switched off in Settings → Marketing";

/** A feedback action refused while asking for feedback is switched off: 409 `FEEDBACK_OFF`. */
export class FeedbackOffError extends ApiError {
  constructor() {
    super(FEEDBACK_OFF_MESSAGE, 409, "FEEDBACK_OFF");
    this.name = "FeedbackOffError";
  }
}

type SettingsLike = { marketing?: unknown };

async function marketingOf(settings?: SettingsLike): Promise<unknown> {
  return (settings ?? (await getSettingsLean())).marketing;
}

/** Whether customers are asked for their feedback, from the given settings or the request's read. */
export async function feedbackSwitchedOn(settings?: SettingsLike): Promise<boolean> {
  return feedbackSwitchedOnIn(await marketingOf(settings));
}

/** Refuses (`FeedbackOffError`) while asking for feedback is switched off. */
export async function assertFeedbackOn(settings?: SettingsLike): Promise<void> {
  if (!(await feedbackSwitchedOn(settings))) throw new FeedbackOffError();
}

/** Who is asked: those who agreed to offers on the channel (`subscribed`, the default), or everyone. */
export async function feedbackAudienceOf(settings?: SettingsLike): Promise<FeedbackAudience> {
  return normalizeMarketingSettings(await marketingOf(settings)).feedbackAudience;
}
