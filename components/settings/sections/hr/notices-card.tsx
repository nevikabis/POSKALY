"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings } from "@/lib/settings/sections/hr";

/**
 * Settings → HR → Notices (docs/HRM_PLAN.md §4.15, P31, P7): whether
 * employees without a login hear of their roster by text or by email (both
 * off: every text is billed), and how many days before a document expires
 * it is announced. Who else hears of what is Settings → Notifications'.
 */
export function HrNoticesCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const smsReady = settings._meta?.smsReady === true;
  const emailOn = settings.email?.enabled === true;

  return (
    <Card data-testid="hr-notices-card">
      <CardHeader>
        <CardTitle>{tSafe("admin.settings.hr.notices.title", "Notices")}</CardTitle>
        <CardDescription>
          {tSafe(
            "admin.settings.hr.notices.description",
            "People with a login see their shifts and leave in the bell and on My work; Settings → Notifications says who else hears of what. These are for the rest.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingSwitchItem
            title={tSafe("admin.settings.hr.notices.rosterSms", "Text the roster to people without a login")}
            description={
              smsReady
                ? tSafe(
                    "admin.settings.hr.notices.rosterSmsDesc",
                    "When a week is published, or a published shift changes, a text goes to the phone number on their HR file. Each text is billed by your SMS provider.",
                  )
                : tSafe("admin.settings.hr.notices.smsNotReady", "Texts go out once SMS is switched on in Settings → SMS and a test message has been sent.")
            }
            checked={hr.rosterSms}
            onCheckedChange={(on) => updateField("hr.rosterSms", on)}
          />
          <SettingSwitchItem
            title={tSafe("admin.settings.hr.notices.rosterEmail", "Email the roster to people without a login")}
            description={
              emailOn
                ? tSafe("admin.settings.hr.notices.rosterEmailDesc", "The same, by email, to the address on their HR file.")
                : tSafe("admin.settings.hr.notices.emailNotReady", "Emails go out once Settings → Email is set up.")
            }
            checked={hr.rosterEmail}
            onCheckedChange={(on) => updateField("hr.rosterEmail", on)}
          />
          <SettingRow
            inputId="hr-document-expiry-days"
            label={tSafe("admin.settings.hr.notices.documentDays", "Tell me before a document expires")}
            hint={tSafe(
              "admin.settings.hr.notices.documentDaysHint",
              "Contracts, IDs and certificates on an HR file with an expiry date are announced this many days before, once, to the people who manage employees.",
            )}
          >
            <NumberInput
              id="hr-document-expiry-days"
              className="w-24 tabular-nums"
              min={HR_BOUNDS.documentExpiryNoticeDays.min}
              max={HR_BOUNDS.documentExpiryNoticeDays.max}
              step={1}
              value={hr.documentExpiryNoticeDays}
              whenEmpty="keep"
              onValueChange={(next) => {
                if (next !== undefined) updateField("hr.documentExpiryNoticeDays", Math.round(next));
              }}
            />
            <SettingUnit>{tSafe("admin.settings.hr.notices.days", "days")}</SettingUnit>
          </SettingRow>
        </SettingList>
      </CardContent>
    </Card>
  );
}
