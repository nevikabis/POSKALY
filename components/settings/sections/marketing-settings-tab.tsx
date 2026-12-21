"use client";

import { useLocale, useTranslations } from "next-intl";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import type { Settings } from "@/components/settings/types";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { isValidLocale } from "@/config/i18n.config";
import { MARKETING_BOUNDS, normalizeMarketingSettings } from "@/lib/settings/sections/marketing";
import { MarketingFeedbackCard } from "./marketing-feedback-card";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/**
 * Settings → Marketing (docs/CRM_PLAN.md §4.9): the limits every offer obeys
 * (quiet hours, how many offers one customer gets, how many offer texts go a
 * day), the opt-out line under an offer text in each language, how long a
 * customer's message history is kept, the days a sale counts as "came back",
 * and the Coupons switch. A reminder that consent and sender rules differ by
 * country sits on top: posify asks for consent, the law is the business's.
 */
export function MarketingSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { settings, updateField } = props;
  const marketing = normalizeMarketingSettings(settings.marketing);
  const typed = (settings.marketing ?? {}) as Partial<typeof marketing>;
  // The times as typed: the reader would fall back to the default on a half-typed one.
  const quietStart = typeof typed.quietHours?.start === "string" ? typed.quietHours.start : marketing.quietHours.start;
  const quietEnd = typeof typed.quietHours?.end === "string" ? typed.quietHours.end : marketing.quietHours.end;
  const lines = (typed.smsOptOutLine ?? {}) as Record<string, string>;

  // The languages offers are written in: the business's default first, then the others it offers.
  const defaultLanguage = isValidLocale(settings.general?.defaultLanguage ?? "") ? settings.general.defaultLanguage : "en";
  const languages = [defaultLanguage, ...(settings.general?.supportedLanguages ?? []).filter((code) => isValidLocale(code) && code !== defaultLanguage)];
  const languageName = (code: string) => {
    try {
      return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
    } catch {
      return code;
    }
  };

  const quietOff = quietStart === quietEnd;

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("marketing.settings.title", "Marketing")}
        description={tSafe(
          "marketing.settings.description",
          "The limits every offer obeys, the line under an offer text, how long message history is kept, and coupons.",
        )}
      />

      <div
        className="flex gap-3 rounded-lg border border-status-warning-line bg-status-warning-soft p-4 text-sm text-status-warning-ink"
        role="note"
        data-testid="marketing-law-note"
      >
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <div className="space-y-1">
          <p>
            {tSafe(
              "marketing.settings.lawNote",
              "In many countries an offer needs the customer's consent, and in some (India, the United States) the SMS sender's name must be registered first. Ask your SMS company about the rules in your country.",
            )}
          </p>
          <p>
            {tSafe(
              "marketing.settings.bulkEmailNote",
              "A mailbox such as Gmail is not made for bulk email: it may block you or send offers to spam. For more than a few hundred emails, use a bulk email service in Settings → Email.",
            )}
          </p>
          <p className="text-xs opacity-80">{tSafe("marketing.settings.notLegalAdvice", "This is a reminder, not legal advice.")}</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("marketing.settings.limits", "Limits")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingRow
              inputId="marketingQuietStart"
              label={tSafe("marketing.settings.quietHours", "Quiet hours")}
              hint={
                quietOff
                  ? tSafe("marketing.settings.quietHoursOff", "The same time twice: offers may go at any hour.")
                  : tSafe(
                      "marketing.settings.quietHoursHint",
                      "No offer goes out between these times, on the business's clock. A campaign set inside them starts when they end.",
                    )
              }
            >
              <Input
                id="marketingQuietStart"
                type="time"
                className="w-32 tabular-nums"
                value={quietStart}
                onChange={(event) => updateField("marketing.quietHours", { start: event.target.value, end: quietEnd })}
              />
              <SettingUnit>{tSafe("marketing.settings.to", "to")}</SettingUnit>
              <Input
                id="marketingQuietEnd"
                type="time"
                aria-label={tSafe("marketing.settings.quietHoursEnd", "Quiet hours end")}
                className="w-32 tabular-nums"
                value={quietEnd}
                onChange={(event) => updateField("marketing.quietHours", { start: quietStart, end: event.target.value })}
              />
            </SettingRow>
            <SettingRow
              inputId="marketingFrequencyCount"
              label={tSafe("marketing.settings.frequency", "Offers to one customer")}
              hint={tSafe(
                "marketing.settings.frequencyHint",
                "At most this many offers to one customer in so many days; one more is left out. An offer by SMS and email counts once. 0: no limit.",
              )}
            >
              <NumberInput
                id="marketingFrequencyCount"
                className="w-20 tabular-nums"
                min={MARKETING_BOUNDS.frequencyCount.min}
                max={MARKETING_BOUNDS.frequencyCount.max}
                step={1}
                value={marketing.frequencyCap.count}
                whenEmpty={0}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("marketing.frequencyCap", { count: next ?? 0, days: marketing.frequencyCap.days })}
              />
              <SettingUnit>{tSafe("marketing.settings.offersIn", "offers in")}</SettingUnit>
              <NumberInput
                id="marketingFrequencyDays"
                aria-label={tSafe("marketing.settings.frequencyDays", "Days")}
                className="w-20 tabular-nums"
                min={MARKETING_BOUNDS.frequencyDays.min}
                max={MARKETING_BOUNDS.frequencyDays.max}
                step={1}
                value={marketing.frequencyCap.days}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) updateField("marketing.frequencyCap", { count: marketing.frequencyCap.count, days: next });
                }}
              />
              <SettingUnit>{tSafe("marketing.settings.days", "days")}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="marketingDailySmsCap"
              label={tSafe("marketing.settings.dailySmsCap", "Offer texts a day")}
              hint={tSafe(
                "marketing.settings.dailySmsCapHint",
                "Across the business. Reaching it pauses a campaign until the next day, and the Owners are told. Receipts and reminders do not count. 0: no limit.",
              )}
            >
              <NumberInput
                id="marketingDailySmsCap"
                className="w-28 tabular-nums"
                min={MARKETING_BOUNDS.dailySmsCap.min}
                max={MARKETING_BOUNDS.dailySmsCap.max}
                step={1}
                value={marketing.dailySmsCap}
                whenEmpty={0}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("marketing.dailySmsCap", next ?? 0)}
              />
              <SettingUnit>{tSafe("marketing.settings.texts", "texts")}</SettingUnit>
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("marketing.settings.optOut", "Line under an offer text")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-muted-foreground text-sm">
            {tSafe(
              "marketing.settings.optOutHint",
              "Added under every offer text, unless the text already has it. With Twilio, an empty line uses \"Reply STOP to opt out\" in that language, and Twilio stops anyone who replies STOP. A plain HTTP gateway hears no replies: write how to stop the offers (a number to call, a word to send), or offers by SMS will not go.",
            )}
          </p>
          <SettingList>
            {languages.map((code) => (
              <SettingRow key={code} inputId={`marketingOptOut-${code}`} label={languageName(code)}>
                <Input
                  id={`marketingOptOut-${code}`}
                  className="w-full max-w-sm"
                  maxLength={MARKETING_BOUNDS.optOutLine}
                  placeholder={tSafe("marketing.settings.optOutDefault", "Reply STOP to opt out")}
                  value={lines[code] ?? ""}
                  onChange={(event) => updateField("marketing.smsOptOutLine", { ...lines, [code]: event.target.value })}
                />
              </SettingRow>
            ))}
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("marketing.settings.history", "History and results")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingRow
              inputId="marketingHistoryMonths"
              label={tSafe("marketing.settings.historyMonths", "Keep message history")}
              hint={tSafe(
                "marketing.settings.historyMonthsHint",
                "A customer's messages (receipts, reminders, offers) are deleted after this many months. Privacy laws ask you not to keep them for ever.",
              )}
            >
              <NumberInput
                id="marketingHistoryMonths"
                className="w-20 tabular-nums"
                min={MARKETING_BOUNDS.historyMonths.min}
                max={MARKETING_BOUNDS.historyMonths.max}
                step={1}
                value={marketing.historyMonths}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) updateField("marketing.historyMonths", next);
                }}
              />
              <SettingUnit>{tSafe("marketing.settings.months", "months")}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="marketingReturnWindow"
              label={tSafe("marketing.settings.returnWindow", "\"Came back\" within")}
              hint={tSafe(
                "marketing.settings.returnWindowHint",
                "A campaign's results count the customers who bought within this many days of its message. The results page can change it for a look.",
              )}
            >
              <NumberInput
                id="marketingReturnWindow"
                className="w-20 tabular-nums"
                min={MARKETING_BOUNDS.returnWindowDays.min}
                max={MARKETING_BOUNDS.returnWindowDays.max}
                step={1}
                value={marketing.returnWindowDays}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) updateField("marketing.returnWindowDays", next);
                }}
              />
              <SettingUnit>{tSafe("marketing.settings.days", "days")}</SettingUnit>
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("marketing.settings.coupons", "Coupons")}
              description={tSafe(
                "marketing.settings.couponsHint",
                "Codes customers give at the till for a discount (Marketing → Coupons). Off: the menu entry is hidden and no coupon is taken.",
              )}
              checked={marketing.couponsEnabled}
              onCheckedChange={(on) => updateField("marketing.couponsEnabled", on)}
            />
            {/* CRM 2 P42: automatic offers at all (lib/marketing/promotion-switch.ts). */}
            <SettingSwitchItem
              title={tSafe("marketing.promotions.settings.title", "Promotions")}
              description={tSafe(
                "marketing.promotions.settings.hint",
                "Offers the till applies by itself, offline too, such as buy two get one free or a happy hour (Marketing → Promotions). Off: the menu entry is hidden and no sale gets an offer.",
              )}
              checked={marketing.promotionsEnabled}
              onCheckedChange={(on) => updateField("marketing.promotionsEnabled", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      <MarketingFeedbackCard marketing={marketing} updateField={updateField} />

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
      />
    </div>
  );
}
