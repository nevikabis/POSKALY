"use client";

import { useTranslations } from "next-intl";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { SettingList, SettingRow, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { MarketingSettings } from "@/lib/settings/sections/marketing";

/**
 * Settings → Marketing → Feedback (CRM 2 P46): asking customers how it was,
 * the day after a sale, and whom. Off for a new business. "Everyone" asks
 * those never asked about offers too, under a warning: some countries count
 * the ask itself as an offer.
 */
export function MarketingFeedbackCard({
  marketing,
  updateField,
}: {
  marketing: MarketingSettings;
  updateField: (path: string, value: unknown) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <Card data-testid="marketing-feedback-card">
      <CardHeader>
        <CardTitle>{tSafe("admin.settings.marketing.feedback.title", "Feedback")}</CardTitle>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingSwitchItem
            title={tSafe("admin.settings.marketing.feedback.enabled", "Ask customers how it was")}
            description={tSafe(
              "admin.settings.marketing.feedback.enabledHint",
              "The day after a sale, at the digest hour (Settings → Notifications), one text or email asks the customer to rate it from 1 to 5. Once in 30 days a customer, never for a voided or returned sale, and never in the quiet hours. A rating of 2 or less tells the branch's managers and makes a follow-up task. The words are in Marketing → Templates.",
            )}
            checked={marketing.feedbackEnabled}
            onCheckedChange={(on) => updateField("marketing.feedbackEnabled", on)}
          />
          <SettingRow
            inputId="marketingFeedbackAudience"
            label={tSafe("admin.settings.marketing.feedback.audience", "Who is asked")}
            hint={tSafe(
              "admin.settings.marketing.feedback.audienceHint",
              "Those who agreed to offers on that channel, or also those never asked. Nobody who said no to offers is asked.",
            )}
          >
            <NativeSelect
              id="marketingFeedbackAudience"
              className="w-64"
              value={marketing.feedbackAudience}
              disabled={!marketing.feedbackEnabled}
              onChange={(event) => updateField("marketing.feedbackAudience", event.target.value)}
            >
              <option value="subscribed">{tSafe("admin.settings.marketing.feedback.subscribed", "Those who agreed to offers")}</option>
              <option value="everyone">{tSafe("admin.settings.marketing.feedback.everyone", "Everyone")}</option>
            </NativeSelect>
          </SettingRow>
        </SettingList>
        {marketing.feedbackEnabled && marketing.feedbackAudience === "everyone" ? (
          <div
            className="mt-3 flex gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
            role="note"
            data-testid="marketing-feedback-warning"
          >
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>
              {tSafe(
                "admin.settings.marketing.feedback.everyoneWarning",
                "In some countries asking for feedback counts as an offer and needs the customer's consent. Ask everyone only where your law allows it.",
              )}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
