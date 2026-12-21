"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { CampaignRecipientStatus, CampaignSkipReason, CampaignStatus, MessageChannel } from "@/lib/marketing/marketing-values";

// i18n-prefix: marketing.campaigns.
/** The words the Campaigns pages share: states, reasons and channels. */
export function useCampaignLabels() {
  const tSafe = useFallbackTranslator(useTranslations());

  const status = useCallback(
    (value: CampaignStatus) =>
      ({
        draft: tSafe("marketing.campaigns.status.draft", "Draft"),
        scheduled: tSafe("marketing.campaigns.status.scheduled", "Scheduled"),
        sending: tSafe("marketing.campaigns.status.sending", "Sending"),
        paused: tSafe("marketing.campaigns.status.paused", "Paused"),
        sent: tSafe("marketing.campaigns.status.sent", "Sent"),
        cancelled: tSafe("marketing.campaigns.status.cancelled", "Cancelled"),
      })[value],
    [tSafe],
  );

  const recipientStatus = useCallback(
    (value: CampaignRecipientStatus) =>
      ({
        pending: tSafe("marketing.campaigns.recipientStatus.pending", "Not sent yet"),
        queued: tSafe("marketing.campaigns.recipientStatus.queued", "Waiting to go"),
        skipped: tSafe("marketing.campaigns.recipientStatus.skipped", "Left out"),
        sent: tSafe("marketing.campaigns.recipientStatus.sent", "Sent"),
        delivered: tSafe("marketing.campaigns.recipientStatus.delivered", "Delivered"),
        failed: tSafe("marketing.campaigns.recipientStatus.failed", "Failed"),
      })[value],
    [tSafe],
  );

  const skipReason = useCallback(
    (value: CampaignSkipReason) =>
      ({
        no_consent: tSafe("marketing.campaigns.skip.no_consent", "Has not agreed to offers"),
        no_address: tSafe("marketing.campaigns.skip.no_address", "No phone or email"),
        invalid: tSafe("marketing.campaigns.skip.invalid", "Number or address does not work"),
        frequency: tSafe("marketing.campaigns.skip.frequency", "Had enough offers lately"),
        unsubscribed: tSafe("marketing.campaigns.skip.unsubscribed", "Said no to offers"),
        daily_cap: tSafe("marketing.campaigns.skip.daily_cap", "Day's SMS limit reached"),
      })[value],
    [tSafe],
  );

  const channel = useCallback(
    (value: MessageChannel) => (value === "sms" ? tSafe("marketing.campaigns.channel.sms", "SMS") : tSafe("marketing.campaigns.channel.email", "Email")),
    [tSafe],
  );

  return { tSafe, status, recipientStatus, skipReason, channel };
}
