"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Settings } from "@/components/settings/types";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import {
  normalizeQuotationSettings,
  QUOTATION_BOUNDS,
  QUOTATION_CONVERT_PRICES,
  type QuotationConvertPrice,
} from "@/lib/settings/sections/quotations";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/**
 * Settings → Quotations (docs/QUOTATION_PLAN.md P15, P1): the one switch,
 * how many days a new quotation runs for, the terms it starts with, and which
 * prices a sale made from a valid one takes.
 */
export function QuotationsSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { settings, updateField } = props;
  const quotations = normalizeQuotationSettings(settings.quotations);
  // The terms as typed: the reader trims them.
  const typedTerms = typeof settings.quotations?.terms === "string" ? settings.quotations.terms : quotations.terms;
  const priceLabels: Record<QuotationConvertPrice, string> = {
    quoted: tSafe("settings.quotations.convertQuoted", "The quoted prices, while the quotation is valid"),
    today: tSafe("settings.quotations.convertToday", "Today's prices, always"),
  };

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("settings.quotations.title", "Quotations")}
        description={tSafe(
          "settings.quotations.description",
          "Written price offers for a customer before a sale: whether you use them, how long they last and what they say.",
        )}
      />

      <Card>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("settings.quotations.enabled", "Quotations")}
              description={tSafe(
                "settings.quotations.enabledHint",
                "Sales → Quotations, and Open quotation at the till. Off: both are hidden and none can be made or sold; those already made are kept.",
              )}
              checked={quotations.enabled}
              onCheckedChange={(on) => updateField("quotations.enabled", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("settings.quotations.newQuotations", "New quotations")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <SettingList>
            <SettingRow
              inputId="quotationValidityDays"
              label={tSafe("settings.quotations.validityDays", "Valid for")}
              hint={tSafe("settings.quotations.validityDaysHint", "From the day a quotation is made. Each quotation can be given another day.")}
            >
              <NumberInput
                id="quotationValidityDays"
                className="w-20 tabular-nums"
                min={QUOTATION_BOUNDS.validityDays.min}
                max={QUOTATION_BOUNDS.validityDays.max}
                step={1}
                value={quotations.validityDays}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) updateField("quotations.validityDays", next);
                }}
              />
              <SettingUnit>{tSafe("settings.quotations.days", "days")}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="quotationConvertPrice"
              label={tSafe("settings.quotations.convertPrice", "Prices when sold")}
              hint={tSafe(
                "settings.quotations.convertPriceHint",
                "What a sale made from a quotation charges. Past its last day a quotation always sells at today's prices. Tax is always worked out at today's rates.",
              )}
            >
              <Select value={quotations.convertPrice} onValueChange={(value) => updateField("quotations.convertPrice", value)}>
                <SelectTrigger id="quotationConvertPrice" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {QUOTATION_CONVERT_PRICES.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {priceLabels[choice]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
          </SettingList>
          <div className="space-y-2">
            <Label htmlFor="quotationTerms">{tSafe("settings.quotations.terms", "Terms")}</Label>
            <Textarea
              id="quotationTerms"
              value={typedTerms}
              rows={4}
              maxLength={QUOTATION_BOUNDS.terms}
              placeholder={tSafe("settings.quotations.termsPlaceholder", "For example: prices include delivery within the city; payment on delivery.")}
              onChange={(event) => updateField("quotations.terms", event.target.value)}
            />
            <p className="text-muted-foreground text-sm">
              {tSafe("settings.quotations.termsHint", "Printed at the foot of every new quotation. Each quotation can change its own.")}
            </p>
          </div>
        </CardContent>
      </Card>

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
      />
    </div>
  );
}
