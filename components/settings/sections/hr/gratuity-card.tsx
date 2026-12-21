"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, HR_GRATUITY_PARTIAL_YEAR, HR_GRATUITY_UNITS, normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Gratuity (docs/HRM2_PLAN.md §4.9, Q20): the switch (W0),
 * and under it how much a year of service is worth (months or days of the
 * last basic pay), the minimum years, how a part year counts, and the
 * optional monthly provision.
 */
export function HrGratuityCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const gratuity = hr.gratuity;
  const unitLabels = {
    months: tSafe("admin.settings.hr.gratuity.unitMonths", "months of basic pay"),
    days: tSafe("admin.settings.hr.gratuity.unitDays", "days of basic pay (a month is 30 days)"),
  };
  const partialLabels = {
    prorate: tSafe("admin.settings.hr.gratuity.partialProrate", "Count it as it is"),
    round_half: tSafe("admin.settings.hr.gratuity.partialRoundHalf", "Six months or more is a year"),
    ignore: tSafe("admin.settings.hr.gratuity.partialIgnore", "Whole years only"),
  };
  return (
    <HrFeatureSwitchCard
      testId="hr-gratuity-card"
      title={tSafe("hr.features.gratuity.title", "Gratuity")}
      description={tSafe("hr.features.gratuity.description", "Work out gratuity when employment ends, from the years of service and the last basic pay, with a monthly provision if you want one.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.gratuity.enabled",
          title: tSafe("hr.features.gratuity.switch", "Pay gratuity"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: gratuity.enabled,
        },
      ]}
    >
      <SettingList>
        <SettingRow inputId="hr-gratuity-per-year" label={tSafe("admin.settings.hr.gratuity.perYear", "For each year of service")}>
          <NumberInput
            id="hr-gratuity-per-year"
            className="w-20 tabular-nums"
            min={HR_BOUNDS.gratuityPerYear.min}
            max={HR_BOUNDS.gratuityPerYear.max}
            step={0.5}
            value={gratuity.perYear}
            whenEmpty="keep"
            onValueChange={(next) => {
              if (next !== undefined) updateField("hr.gratuity.perYear", next);
            }}
          />
          <Select value={gratuity.unit} onValueChange={(value) => updateField("hr.gratuity.unit", value)}>
            <SelectTrigger aria-label={tSafe("admin.settings.hr.gratuity.unit", "Unit")} className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HR_GRATUITY_UNITS.map((unit) => (
                <SelectItem key={unit} value={unit}>
                  {unitLabels[unit]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          inputId="hr-gratuity-min-years"
          label={tSafe("admin.settings.hr.gratuity.minYears", "Years of service before any is due")}
          hint={tSafe("admin.settings.hr.gratuity.minYearsHint", "Someone who leaves sooner gets none.")}
        >
          <NumberInput
            id="hr-gratuity-min-years"
            className="w-20 tabular-nums"
            min={HR_BOUNDS.gratuityMinYears.min}
            max={HR_BOUNDS.gratuityMinYears.max}
            step={0.5}
            value={gratuity.minYears}
            whenEmpty="keep"
            onValueChange={(next) => {
              if (next !== undefined) updateField("hr.gratuity.minYears", next);
            }}
          />
          <SettingUnit>{tSafe("admin.settings.hr.gratuity.years", "years")}</SettingUnit>
        </SettingRow>
        <SettingRow inputId="hr-gratuity-partial" label={tSafe("admin.settings.hr.gratuity.partialYear", "A year not yet full")}>
          <Select value={gratuity.partialYear} onValueChange={(value) => updateField("hr.gratuity.partialYear", value)}>
            <SelectTrigger id="hr-gratuity-partial" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HR_GRATUITY_PARTIAL_YEAR.map((rule) => (
                <SelectItem key={rule} value={rule}>
                  {partialLabels[rule]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingSwitchItem
          title={tSafe("admin.settings.hr.gratuity.provision", "Provide for it every month")}
          description={tSafe(
            "admin.settings.hr.gratuity.provisionHint",
            "Each pay run books what has built up to Gratuity provision, so the cost falls month by month; the payout then comes out of it.",
          )}
          checked={gratuity.provision}
          onCheckedChange={(on) => updateField("hr.gratuity.provision", on)}
        />
      </SettingList>
    </HrFeatureSwitchCard>
  );
}
