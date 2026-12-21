"use client";

import type { ReactNode } from "react";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingBlock, SettingList, SettingRow, SettingUnit } from "@/components/settings/fields/setting-row";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, HR_PF_BASES, HR_PF_ELIGIBILITY, HR_PF_HELD_BY, normalizeHrSettings, type HrVestingStep } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Provident fund (docs/HRM2_PLAN.md §4.8, Q19): the switch
 * (W0), and under it the two percents, what they are worked out on, who
 * joins and when, who holds the money, and how much of the business's share
 * is theirs after so many years.
 */
export function HrPfCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const pf = hr.pf;
  const percent = (path: "employeePercent" | "employerPercent", id: string, label: string, hint: string) => (
    <SettingRow inputId={id} label={label} hint={hint}>
      <NumberInput
        id={id}
        className="w-24 tabular-nums"
        min={HR_BOUNDS.pfPercent.min}
        max={HR_BOUNDS.pfPercent.max}
        step={0.5}
        value={pf[path]}
        onValueChange={(next) => updateField(`hr.pf.${path}`, next ?? null)}
      />
      <SettingUnit>%</SettingUnit>
    </SettingRow>
  );
  const baseLabels = {
    basic: tSafe("admin.settings.hr.pf.baseBasic", "Basic pay (and lines marked for the fund)"),
    gross: tSafe("admin.settings.hr.pf.baseGross", "Gross pay"),
  };
  const eligibleLabels = {
    from_hire: tSafe("admin.settings.hr.pf.eligibleFromHire", "From the day they start"),
    after_confirmation: tSafe("admin.settings.hr.pf.eligibleConfirmation", "Once confirmed after probation"),
    after_months: tSafe("admin.settings.hr.pf.eligibleMonths", "After some months"),
  };
  const heldByLabels = {
    fund: tSafe("admin.settings.hr.pf.heldByFund", "A separate fund (trust)"),
    business: tSafe("admin.settings.hr.pf.heldByBusiness", "The business itself"),
  };
  const setVesting = (steps: HrVestingStep[]) => updateField("hr.pf.vesting", steps);

  return (
    <HrFeatureSwitchCard
      testId="hr-pf-card"
      title={tSafe("hr.features.pf.title", "Provident fund")}
      description={tSafe("hr.features.pf.description", "Keep the employee's share back and add the business's share, by the percents you set, held by a separate fund or by the business.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.pf.enabled",
          title: tSafe("hr.features.pf.switch", "Run a provident fund"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: pf.enabled,
        },
      ]}
    >
      <SettingList>
        {percent("employeePercent", "hr-pf-employee", tSafe("admin.settings.hr.pf.employeePercent", "Employee's share"), tSafe("admin.settings.hr.pf.employeePercentHint", "Kept back from their pay each pay run."))}
        {percent("employerPercent", "hr-pf-employer", tSafe("admin.settings.hr.pf.employerPercent", "Business's share"), tSafe("admin.settings.hr.pf.employerPercentHint", "Added by the business on top of their pay."))}
        <SettingRow inputId="hr-pf-base" label={tSafe("admin.settings.hr.pf.base", "Worked out on")} hint={tSafe("admin.settings.hr.pf.baseHint", "A bonus run counts only the lines marked for the fund.")}>
          <Select value={pf.base} onValueChange={(value) => updateField("hr.pf.base", value)}>
            <SelectTrigger id="hr-pf-base" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HR_PF_BASES.map((base) => (
                <SelectItem key={base} value={base}>
                  {baseLabels[base]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow inputId="hr-pf-eligible" label={tSafe("admin.settings.hr.pf.eligible", "Who joins")} hint={tSafe("admin.settings.hr.pf.eligibleHint", "A date set on someone's file wins over this.")}>
          <Select value={pf.eligible} onValueChange={(value) => updateField("hr.pf.eligible", value)}>
            <SelectTrigger id="hr-pf-eligible" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HR_PF_ELIGIBILITY.map((rule) => (
                <SelectItem key={rule} value={rule}>
                  {eligibleLabels[rule]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {pf.eligible === "after_months" ? (
            <>
              <NumberInput
                aria-label={tSafe("admin.settings.hr.pf.afterMonths", "Months")}
                className="w-20 tabular-nums"
                min={HR_BOUNDS.pfAfterMonths.min}
                max={HR_BOUNDS.pfAfterMonths.max}
                step={1}
                value={pf.afterMonths}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("hr.pf.afterMonths", Math.round(next));
                }}
              />
              <SettingUnit>{tSafe("admin.settings.hr.pf.months", "months")}</SettingUnit>
            </>
          ) : null}
        </SettingRow>
        <SettingRow
          inputId="hr-pf-held-by"
          label={tSafe("admin.settings.hr.pf.heldBy", "Who holds the money")}
          hint={
            pf.heldBy === "business"
              ? tSafe("admin.settings.hr.pf.heldByBusinessHint", "It stays in Provident fund payable and is paid back on their final pay run.")
              : tSafe("admin.settings.hr.pf.heldByFundHint", "Pay it on to the fund with Pay out deductions; posify keeps the record.")
          }
        >
          <Select value={pf.heldBy} onValueChange={(value) => updateField("hr.pf.heldBy", value)}>
            <SelectTrigger id="hr-pf-held-by" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HR_PF_HELD_BY.map((holder) => (
                <SelectItem key={holder} value={holder}>
                  {heldByLabels[holder]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingBlock
          label={tSafe("admin.settings.hr.pf.vesting", "Vesting")}
          hint={tSafe("admin.settings.hr.pf.vestingHint", "How much of the business's share is theirs after so many years of service. No steps: all of it from the first day.")}
        >
          <div className="space-y-2">
            {pf.vesting.map((step, index) => (
              <div key={index} className="flex flex-wrap items-center gap-2">
                <SettingUnit>{tSafe("admin.settings.hr.pf.after", "After")}</SettingUnit>
                <NumberInput
                  aria-label={tSafe("admin.settings.hr.pf.years", "years")}
                  className="w-20 tabular-nums"
                  min={HR_BOUNDS.pfVestingYears.min}
                  max={HR_BOUNDS.pfVestingYears.max}
                  step={0.5}
                  value={step.years}
                  whenEmpty="keep"
                  onValueChange={(next) => {
                    if (next !== undefined) setVesting(pf.vesting.map((entry, at) => (at === index ? { ...entry, years: next } : entry)));
                  }}
                />
                <SettingUnit>{tSafe("admin.settings.hr.pf.years", "years")}</SettingUnit>
                <NumberInput
                  aria-label={tSafe("admin.settings.hr.pf.vestedPercent", "percent theirs")}
                  className="w-20 tabular-nums"
                  min={0}
                  max={100}
                  step={5}
                  value={step.percent}
                  whenEmpty="keep"
                  onValueChange={(next) => {
                    if (next !== undefined) setVesting(pf.vesting.map((entry, at) => (at === index ? { ...entry, percent: next } : entry)));
                  }}
                />
                <SettingUnit>{tSafe("admin.settings.hr.pf.vestedPercent", "percent theirs")}</SettingUnit>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={tSafe("admin.settings.hr.pf.removeStep", "Remove this step")}
                  onClick={() => setVesting(pf.vesting.filter((_, at) => at !== index))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            {pf.vesting.length < HR_BOUNDS.vestingSteps ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const last = pf.vesting.at(-1);
                  setVesting([...pf.vesting, { years: last ? last.years + 1 : 3, percent: last ? Math.min(100, last.percent + 25) : 100 }]);
                }}
              >
                <Plus className="mr-1.5 h-4 w-4" />
                {tSafe("admin.settings.hr.pf.addStep", "Add a step")}
              </Button>
            ) : null}
          </div>
        </SettingBlock>
      </SettingList>
    </HrFeatureSwitchCard>
  );
}
