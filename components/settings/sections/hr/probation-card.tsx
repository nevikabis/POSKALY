"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Probation (docs/HRM2_PLAN.md §4.10): how long a new
 * employee's probation lasts, how many days before its end their manager
 * hears, whether leave builds up during it (off: held, and granted in full
 * once they are confirmed), and whether a bonus run counts them in.
 */
export function HrProbationCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  return (
    <HrFeatureSwitchCard
      testId="hr-probation-card"
      title={tSafe("hr.features.probation.title", "Probation")}
      description={tSafe("hr.features.probation.description", "Give new employees a probation period, be reminded before it ends, and confirm, extend or end it.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.probation.enabled",
          title: tSafe("hr.features.probation.switch", "Use probation"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.probation.enabled,
        },
      ]}
    >
      <SettingList>
        <SettingRow
          inputId="hr-probation-months"
          label={tSafe("admin.settings.hr.probation.months", "Probation lasts")}
          hint={tSafe("admin.settings.hr.probation.monthsHint", "From the first day of a new HR file. Each file's own end can be changed on it.")}
        >
          <NumberInput
            id="hr-probation-months"
            className="w-24 tabular-nums"
            min={HR_BOUNDS.probationMonths.min}
            max={HR_BOUNDS.probationMonths.max}
            step={1}
            value={hr.probation.defaultMonths}
            whenEmpty="keep"
            onValueChange={(next) => {
              if (next !== undefined) updateField("hr.probation.defaultMonths", Math.round(next));
            }}
          />
          <SettingUnit>{tSafe("admin.settings.hr.probation.monthsUnit", "months")}</SettingUnit>
        </SettingRow>
        <SettingRow
          inputId="hr-probation-notice"
          label={tSafe("admin.settings.hr.probation.notice", "Tell the manager before it ends")}
          hint={tSafe("admin.settings.hr.probation.noticeHint", "Their manager and the people who manage employees hear in the bell, once, this many days before the end.")}
        >
          <NumberInput
            id="hr-probation-notice"
            className="w-24 tabular-nums"
            min={HR_BOUNDS.probationNoticeDays.min}
            max={HR_BOUNDS.probationNoticeDays.max}
            step={1}
            value={hr.probation.noticeDays}
            whenEmpty="keep"
            onValueChange={(next) => {
              if (next !== undefined) updateField("hr.probation.noticeDays", Math.round(next));
            }}
          />
          <SettingUnit>{tSafe("admin.settings.hr.notices.days", "days")}</SettingUnit>
        </SettingRow>
        <SettingSwitchItem
          title={tSafe("admin.settings.hr.probation.leaveDuring", "Leave builds up during probation")}
          description={tSafe(
            "admin.settings.hr.probation.leaveDuringHint",
            "Off: no leave is granted while someone is on probation. Once they are confirmed they get all of it, counted from their first day.",
          )}
          checked={hr.probation.leaveDuring}
          onCheckedChange={(on) => updateField("hr.probation.leaveDuring", on)}
        />
        <SettingSwitchItem
          title={tSafe("admin.settings.hr.probation.bonusDuring", "People on probation get bonuses")}
          description={tSafe("admin.settings.hr.probation.bonusDuringHint", "Off: a bonus run leaves out whoever is still on probation on its pay day.")}
          checked={hr.probation.bonusDuring}
          onCheckedChange={(on) => updateField("hr.probation.bonusDuring", on)}
        />
      </SettingList>
    </HrFeatureSwitchCard>
  );
}
