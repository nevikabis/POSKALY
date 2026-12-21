"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, HR_OPEN_SHIFT_ASSIGN, normalizeHrSettings, type HrOpenShiftAssign, type HrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

// i18n-prefix: hr.openShifts.settings.assign.
const ASSIGN_FALLBACK: Record<HrOpenShiftAssign, string> = { manager: "A manager picks among those who ask", first: "The first one who may take it" };

/**
 * Settings → HR → More for the roster (docs/HRM2_PLAN.md §4.16, §4.17, Q24,
 * Q25): three switches, off by default, and under each its rules while it
 * is on. Open shifts: who gets one. Availability: whether a manager
 * approves it first. People needed: sales and bills one person handles in
 * an hour, the minimum for an open hour, and how many past weeks to average.
 */
export function HrRosterExtrasCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const staffing = hr.staffing;
  const setStaffing = (patch: Partial<HrSettings["staffing"]>) => updateField("hr.staffing", { ...staffing, ...patch });
  return (
    <HrFeatureSwitchCard
      testId="hr-roster-extras-card"
      title={tSafe("hr.features.rosterExtras.title", "More for the roster")}
      description={tSafe("hr.features.rosterExtras.description", "Shifts anyone can pick up, when people can and cannot work, and how many people the past weeks' sales say you need.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.openShifts.enabled",
          title: tSafe("hr.features.rosterExtras.openShifts.title", "Open shifts"),
          description: tSafe("hr.features.rosterExtras.openShifts.description", "Post shifts with nobody on them for people to ask for."),
          checked: hr.openShifts.enabled,
        },
        {
          path: "hr.availability.enabled",
          title: tSafe("hr.features.rosterExtras.availability.title", "Availability"),
          description: tSafe("hr.features.rosterExtras.availability.description", "Let people say when they cannot work, or would rather."),
          checked: hr.availability.enabled,
        },
        {
          path: "hr.staffing.enabled",
          title: tSafe("hr.features.rosterExtras.staffing.title", "People needed"),
          description: tSafe("hr.features.rosterExtras.staffing.description", "Show, hour by hour, how many people the sales of past weeks suggest."),
          checked: hr.staffing.enabled,
        },
      ]}
    >
      <SettingList>
        {hr.openShifts.enabled ? (
          <SettingRow
            inputId="hr-open-shift-assign"
            label={tSafe("hr.openShifts.settings.assignLabel", "Who gets an open shift")}
            hint={tSafe("hr.openShifts.settings.assignHint", "Only people who work at the branch and are free then may ask: not on leave, not on another shift, not having said they cannot work, and within the working-hours limits.")}
          >
            <Select value={hr.openShifts.assign} onValueChange={(value) => updateField("hr.openShifts.assign", value as HrOpenShiftAssign)}>
              <SelectTrigger id="hr-open-shift-assign" className="w-72" data-testid="hr-open-shift-assign">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HR_OPEN_SHIFT_ASSIGN.map((value) => (
                  <SelectItem key={value} value={value}>
                    {tSafe(`hr.openShifts.settings.assign.${value}`, ASSIGN_FALLBACK[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
        ) : null}
        {hr.availability.enabled ? (
          <SettingSwitchItem
            title={tSafe("hr.availability.settings.needsApproval", "A manager approves availability first")}
            description={tSafe("hr.availability.settings.needsApprovalHint", "Off: what people enter counts at once. On: it waits on the roster until a manager approves it.")}
            checked={hr.availability.needsApproval}
            onCheckedChange={(on) => updateField("hr.availability.needsApproval", on)}
          />
        ) : null}
        {hr.staffing.enabled ? (
          <>
            <SettingRow
              inputId="hr-staffing-sales"
              label={tSafe("hr.staffing.settings.salesPerPerson", "Sales one person handles in an hour")}
              hint={tSafe("hr.staffing.settings.salesPerPersonHint", "Empty: not counted. An hour's average sales ÷ this, rounded up, is the people it needs.")}
            >
              <NumberInput
                id="hr-staffing-sales"
                className="w-32 tabular-nums"
                min={HR_BOUNDS.staffingPerPersonHour.min}
                max={HR_BOUNDS.staffingPerPersonHour.max}
                step={1}
                value={staffing.salesPerPersonHour ?? undefined}
                onValueChange={(next) => setStaffing({ salesPerPersonHour: next ?? null })}
              />
            </SettingRow>
            <SettingRow
              inputId="hr-staffing-bills"
              label={tSafe("hr.staffing.settings.billsPerPerson", "Bills one person handles in an hour")}
              hint={tSafe("hr.staffing.settings.billsPerPersonHint", "Empty: not counted. The larger of the two answers wins.")}
            >
              <NumberInput
                id="hr-staffing-bills"
                className="w-32 tabular-nums"
                min={HR_BOUNDS.staffingPerPersonHour.min}
                max={HR_BOUNDS.staffingPerPersonHour.max}
                step={1}
                value={staffing.billsPerPersonHour ?? undefined}
                onValueChange={(next) => setStaffing({ billsPerPersonHour: next ?? null })}
              />
            </SettingRow>
            <SettingRow
              inputId="hr-staffing-minimum"
              label={tSafe("hr.staffing.settings.minimumPeople", "At least, in an open hour")}
              hint={tSafe("hr.staffing.settings.minimumPeopleHint", "An hour that never had a sale on that day of the week needs nobody.")}
            >
              <div className="flex items-center gap-2">
                <NumberInput
                  id="hr-staffing-minimum"
                  className="w-20 tabular-nums"
                  min={HR_BOUNDS.staffingMinimumPeople.min}
                  max={HR_BOUNDS.staffingMinimumPeople.max}
                  step={1}
                  value={staffing.minimumPeople}
                  whenEmpty="keep"
                  onValueChange={(next) => next !== undefined && setStaffing({ minimumPeople: Math.round(next) })}
                />
                <SettingUnit>{tSafe("hr.staffing.settings.people", "people")}</SettingUnit>
              </div>
            </SettingRow>
            <SettingRow
              inputId="hr-staffing-weeks"
              label={tSafe("hr.staffing.settings.weeks", "Average over")}
              hint={tSafe("hr.staffing.settings.weeksHint", "The same day of the week in this many past weeks, holidays left out.")}
            >
              <div className="flex items-center gap-2">
                <NumberInput
                  id="hr-staffing-weeks"
                  className="w-20 tabular-nums"
                  min={HR_BOUNDS.staffingWeeks.min}
                  max={HR_BOUNDS.staffingWeeks.max}
                  step={1}
                  value={staffing.weeks}
                  whenEmpty="keep"
                  onValueChange={(next) => next !== undefined && setStaffing({ weeks: Math.round(next) })}
                />
                <SettingUnit>{tSafe("hr.staffing.settings.weeksUnit", "weeks")}</SettingUnit>
              </div>
            </SettingRow>
          </>
        ) : null}
      </SettingList>
    </HrFeatureSwitchCard>
  );
}
