"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { EMPLOYMENT_TYPES, type EmploymentType } from "@/lib/hr/hr-values";
import { HR_BOUNDS, HR_LATE_MODES, normalizeHrSettings, type HrLateMode, type HrLateRule, type HrLateTier } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

const MODE_FALLBACK: Record<HrLateMode, string> = {
  days: "So many late days cost days of pay",
  minutes: "By the minute late",
  fixed: "A fixed amount a late day",
  tiers: "In tiers, by how late",
};

const TYPE_FALLBACK: Record<EmploymentType, string> = { full_time: "Full time", part_time: "Part time", casual: "Casual", contract: "Contract" };

/**
 * Settings → HR → Late and early deductions (docs/HRM2_PLAN.md §4.4, Q12, Q13):
 * the switch, then how lateness turns into a deduction (days, minutes, a fixed
 * amount or tiers), the free late days, the cap, early leaving, whether the
 * draft takes it off by itself, and who is exempt. Off by default; on, the
 * draft only warns and offers the line until "take it off by itself" is on.
 */
export function HrLateCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const rule = hr.lateRule;
  const set = (patch: Partial<HrLateRule>) => updateField("hr.lateRule", { ...rule, ...patch });
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);
  const days = tSafe("admin.settings.hr.late.days", "days");
  const minutes = tSafe("admin.settings.hr.late.minutes", "minutes");

  useEffect(() => {
    if (!rule.enabled) return;
    apiClient
      .get<{ departments: Array<{ id: string; name: string }> }>("/api/hr/departments")
      .then((answer) => setDepartments(answer.departments ?? []))
      .catch(() => setDepartments([]));
  }, [rule.enabled]);

  const setTier = (index: number, patch: Partial<HrLateTier>) => set({ tiers: rule.tiers.map((tier, at) => (at === index ? { ...tier, ...patch } : tier)) });
  const toggle = <T extends string>(list: readonly T[], value: T, on: boolean): T[] => (on ? [...new Set([...list, value])] : list.filter((entry) => entry !== value));

  return (
    <HrFeatureSwitchCard
      testId="hr-late-card"
      title={tSafe("hr.features.lateRule.title", "Late and early deductions")}
      description={tSafe("hr.features.lateRule.description", "Take pay off for coming late or leaving early by a rule you set: so many late days cost a day, by the minute, a fixed amount, or in tiers. Forgiven days do not count.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.lateRule.enabled",
          title: tSafe("hr.features.lateRule.switch", "Deduct for late and early days"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: rule.enabled,
        },
      ]}
    >
      <SettingList>
        <SettingRow inputId="hr-late-mode" label={tSafe("admin.settings.hr.late.mode", "How lateness is taken off")} hint={tSafe("admin.settings.hr.late.modeHint", "Lateness counts from the shift's start, past the grace in Time & attendance. Days without a roster are never late.")}>
          <Select value={rule.mode} onValueChange={(value) => set({ mode: value as HrLateMode })}>
            <SelectTrigger id="hr-late-mode" className="w-72" data-testid="hr-late-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HR_LATE_MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {tSafe(`admin.settings.hr.late.modes.${mode}`, MODE_FALLBACK[mode])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        {rule.mode === "days" ? (
          <SettingRow inputId="hr-late-per" label={tSafe("admin.settings.hr.late.every", "Every")} hint={tSafe("admin.settings.hr.late.everyHint", "For example 3 late days cost 1 day of pay. A day's pay is the one the absence deduction uses.")}>
            <NumberInput
              id="hr-late-per"
              className="w-20 tabular-nums"
              min={HR_BOUNDS.latesPerDeduction.min}
              max={HR_BOUNDS.latesPerDeduction.max}
              step={1}
              value={rule.latesPerDeduction}
              whenEmpty="keep"
              onValueChange={(next) => next !== undefined && set({ latesPerDeduction: Math.round(next) })}
            />
            <SettingUnit>{tSafe("admin.settings.hr.late.lateDaysCost", "late days cost")}</SettingUnit>
            <NumberInput
              id="hr-late-deduct-days"
              className="w-20 tabular-nums"
              min={HR_BOUNDS.lateDeductDays.min}
              max={HR_BOUNDS.lateDeductDays.max}
              step={0.5}
              value={rule.deductDays}
              whenEmpty="keep"
              onValueChange={(next) => next !== undefined && set({ deductDays: next })}
            />
            <SettingUnit>{tSafe("admin.settings.hr.late.daysOfPay", "days of pay")}</SettingUnit>
          </SettingRow>
        ) : null}
        {rule.mode === "fixed" ? (
          <SettingRow inputId="hr-late-fixed" label={tSafe("admin.settings.hr.late.fixedAmount", "Amount a late day")}>
            <NumberInput
              id="hr-late-fixed"
              className="w-32 tabular-nums"
              min={HR_BOUNDS.lateFixedAmount.min}
              max={HR_BOUNDS.lateFixedAmount.max}
              step={1}
              value={rule.fixedAmount ?? undefined}
                            onValueChange={(next) => set({ fixedAmount: next ?? null })}
            />
          </SettingRow>
        ) : null}
        {rule.mode === "minutes" ? (
          <p className="text-muted-foreground px-1 py-2 text-sm">
            {tSafe("admin.settings.hr.late.minutesHint", "Each late minute costs a minute's pay: the monthly pay over a month's standard hours (the week's hours × 52 ÷ 12), over 60.")}
          </p>
        ) : null}
        {rule.mode === "tiers" ? (
          <div className="space-y-2 py-2" data-testid="hr-late-tiers">
            <p className="text-muted-foreground text-sm">{tSafe("admin.settings.hr.late.tiersHint", "A day late by at least the first number of minutes and less than the second costs the days of pay beside it. Leave the second empty for no end.")}</p>
            {rule.tiers.map((tier, index) => (
              <div key={index} className="flex flex-wrap items-center gap-2">
                <NumberInput
                  aria-label={tSafe("admin.settings.hr.late.tierFrom", "From minutes")}
                  className="w-20 tabular-nums"
                  min={HR_BOUNDS.lateTierMinutes.min}
                  max={HR_BOUNDS.lateTierMinutes.max}
                  step={1}
                  value={tier.fromMinutes}
                  whenEmpty="keep"
                  onValueChange={(next) => next !== undefined && setTier(index, { fromMinutes: Math.round(next) })}
                />
                <span className="text-muted-foreground text-sm">–</span>
                <NumberInput
                  aria-label={tSafe("admin.settings.hr.late.tierTo", "Up to minutes")}
                  className="w-20 tabular-nums"
                  min={HR_BOUNDS.lateTierMinutes.min}
                  max={HR_BOUNDS.lateTierMinutes.max}
                  step={1}
                  value={tier.toMinutes ?? undefined}
                                    onValueChange={(next) => setTier(index, { toMinutes: next === undefined ? null : Math.round(next) })}
                />
                <SettingUnit>{minutes}</SettingUnit>
                <NumberInput
                  aria-label={tSafe("admin.settings.hr.late.tierDays", "Days of pay")}
                  className="w-20 tabular-nums"
                  min={0}
                  max={31}
                  step={0.25}
                  value={tier.days}
                  whenEmpty="keep"
                  onValueChange={(next) => next !== undefined && setTier(index, { days: next })}
                />
                <SettingUnit>{days}</SettingUnit>
                <Button type="button" variant="ghost" size="icon" aria-label={tSafe("admin.settings.hr.late.removeTier", "Remove tier")} onClick={() => set({ tiers: rule.tiers.filter((_, at) => at !== index) })}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            {rule.tiers.length < HR_BOUNDS.lateTiers ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const last = rule.tiers.at(-1);
                  const from = last?.toMinutes ?? (last ? last.fromMinutes + 30 : 0);
                  set({ tiers: [...rule.tiers, { fromMinutes: from, toMinutes: null, days: 0.5 }] });
                }}
              >
                <Plus className="me-1.5 h-4 w-4" />
                {tSafe("admin.settings.hr.late.addTier", "Add a tier")}
              </Button>
            ) : null}
          </div>
        ) : null}
        <SettingRow inputId="hr-late-free" label={tSafe("admin.settings.hr.late.free", "Free late days")} hint={tSafe("admin.settings.hr.late.freeHint", "The first late days of each pay period cost nothing.")}>
          <NumberInput
            id="hr-late-free"
            className="w-20 tabular-nums"
            min={HR_BOUNDS.lateFreeLates.min}
            max={HR_BOUNDS.lateFreeLates.max}
            step={1}
            value={rule.freeLates}
            whenEmpty="keep"
            onValueChange={(next) => next !== undefined && set({ freeLates: Math.round(next) })}
          />
          <SettingUnit>{days}</SettingUnit>
        </SettingRow>
        <SettingRow inputId="hr-late-cap" label={tSafe("admin.settings.hr.late.cap", "At most")} hint={tSafe("admin.settings.hr.late.capHint", "Never more than this many days of pay a period. Empty: no limit.")}>
          <NumberInput
            id="hr-late-cap"
            className="w-20 tabular-nums"
            min={HR_BOUNDS.lateMaxDaysPerPeriod.min}
            max={HR_BOUNDS.lateMaxDaysPerPeriod.max}
            step={0.5}
            value={rule.maxDaysPerPeriod ?? undefined}
                        onValueChange={(next) => set({ maxDaysPerPeriod: next ?? null })}
          />
          <SettingUnit>{tSafe("admin.settings.hr.late.daysOfPay", "days of pay")}</SettingUnit>
        </SettingRow>
        <SettingSwitchItem
          title={tSafe("admin.settings.hr.late.includeEarly", "Leaving early counts too")}
          description={tSafe("admin.settings.hr.late.includeEarlyDesc", "Leaving before the shift's end, past the grace, is taken off by the same rule, on its own line.")}
          checked={rule.includeEarly}
          onCheckedChange={(on) => set({ includeEarly: on })}
        />
        <SettingSwitchItem
          title={tSafe("admin.settings.hr.late.autoApply", "Take it off by itself")}
          description={tSafe(
            "admin.settings.hr.late.autoApplyDesc",
            "Off: the pay run draft only warns and offers the line, as it does for absences. Check your country's labour law first: in some, pay may not be cut for lateness.",
          )}
          checked={rule.autoApply}
          onCheckedChange={(on) => set({ autoApply: on })}
        />
        <div className="space-y-2 py-2">
          <p className="text-sm font-medium">{tSafe("admin.settings.hr.late.exempt", "Not for")}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {EMPLOYMENT_TYPES.map((type) => (
              <label key={type} className="flex items-center gap-2 text-sm">
                <Checkbox checked={rule.exemptEmploymentTypes.includes(type)} onCheckedChange={(on) => set({ exemptEmploymentTypes: toggle(rule.exemptEmploymentTypes, type, on === true) })} />
                {tSafe(`hr.employees.types.${type}`, TYPE_FALLBACK[type])}
              </label>
            ))}
          </div>
          {departments.length ? (
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {departments.map((department) => (
                <label key={department.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={rule.exemptDepartmentIds.includes(department.id)}
                    onCheckedChange={(on) => set({ exemptDepartmentIds: toggle(rule.exemptDepartmentIds, department.id, on === true) })}
                  />
                  {department.name}
                </label>
              ))}
            </div>
          ) : null}
        </div>
        <p className="text-muted-foreground px-1 pb-1 text-sm">
          {tSafe("admin.settings.hr.late.waiversNote", "A manager forgives a day on the timesheet, with a reason: it then costs nothing here, nor as an absence. The hours themselves never change.")}
        </p>
      </SettingList>
    </HrFeatureSwitchCard>
  );
}
