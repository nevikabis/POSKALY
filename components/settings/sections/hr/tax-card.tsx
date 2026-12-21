"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { SettingList, SettingRow, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Income tax (docs/HRM2_PLAN.md §4.7, E1, Q17, Q18): the
 * switch, and while it is on, what each pay run's tax is rounded to and
 * whether the payslip shows the tax kept in the year so far. The tax years,
 * slabs and rules themselves live in HR → Payroll → Tax.
 */
export function HrTaxCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  return (
    <HrFeatureSwitchCard
      testId="hr-tax-card"
      title={tSafe("hr.features.tax.title", "Income tax")}
      description={tSafe("hr.features.tax.description", "Keep income tax back from pay by the tax years, slabs and rules you set. posify ships no country's tax table.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.tax.enabled",
          title: tSafe("hr.features.tax.switch", "Keep income tax back from pay"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.tax.enabled,
        },
      ]}
    >
      <SettingList>
        <SettingRow
          inputId="hr-tax-round-to"
          label={tSafe("admin.settings.hr.tax.roundTo", "Round each pay run's tax to")}
          hint={tSafe("admin.settings.hr.tax.roundToHint", "To the nearest multiple of this amount, such as 1 or 10. 0 rounds to the currency only.")}
        >
          <NumberInput
            id="hr-tax-round-to"
            className="w-24 tabular-nums"
            min={HR_BOUNDS.taxRoundTo.min}
            max={HR_BOUNDS.taxRoundTo.max}
            step={1}
            value={hr.tax.roundTo}
            whenEmpty="keep"
            onValueChange={(next) => updateField("hr.tax.roundTo", next ?? HR_BOUNDS.taxRoundTo.default)}
          />
        </SettingRow>
        <SettingSwitchItem
          title={tSafe("admin.settings.hr.tax.showOnPayslip", "Show the tax kept this year on the payslip")}
          description={tSafe("admin.settings.hr.tax.showOnPayslipHint", "The payslip adds a line with the income tax kept back in the tax year so far.")}
          checked={hr.tax.showOnPayslip}
          onCheckedChange={(on) => updateField("hr.tax.showOnPayslip", on)}
        />
      </SettingList>
      <p className="text-muted-foreground mt-3 text-xs">
        {tSafe(
          "admin.settings.hr.tax.yearsNote",
          "Set the tax years, their slabs and rules in HR → Payroll → Tax. The rules are yours: check them against your country's law.",
        )}
      </p>
    </HrFeatureSwitchCard>
  );
}
