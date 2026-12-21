"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingUnit } from "@/components/settings/fields/setting-row";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings, type HrLabourRules } from "@/lib/settings/sections/hr";

type RuleKey = keyof HrLabourRules;

/** What a rule starts at when it is ticked on: common values, for the owner to change. */
const START_AT: Record<RuleKey, number> = {
  maxDailyHours: 10,
  maxWeeklyHours: 48,
  minRestHours: 11,
  breakRequiredAfterHours: 6,
  minimumHourlyWage: 0,
  minorMaxDailyHours: 8,
};

/**
 * Settings → HR → Rules, the labour-law reminders (docs/HRM_PLAN.md P35,
 * §4.14): each is off until ticked, and each only warns, in the roster's
 * publish check, on the timesheets and on a pay run. Nothing is ever refused:
 * the law is the owner's to know, posify reminds.
 */
export function HrRulesCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const rules = normalizeHrSettings(settings.hr).labourRules;
  const hours = tSafe("hr.rules.hours", "hours");

  const rule = (key: RuleKey, label: string, hint: string, unit: string | null, step: number) => {
    const value = rules[key];
    const bounds = HR_BOUNDS[key];
    return (
      <SettingRow inputId={`hr-rule-${key}`} label={label} hint={hint}>
        <Checkbox
          id={`hr-rule-${key}-on`}
          checked={value !== null}
          aria-label={label}
          onCheckedChange={(on) => updateField(`hr.labourRules.${key}`, on === true ? START_AT[key] : null)}
        />
        <NumberInput
          id={`hr-rule-${key}`}
          className="w-28 tabular-nums"
          min={bounds.min}
          max={bounds.max}
          step={step}
          value={value ?? undefined}
          disabled={value === null}
          whenEmpty="keep"
          onValueChange={(next) => {
            if (next !== undefined) updateField(`hr.labourRules.${key}`, next);
          }}
        />
        {unit ? <SettingUnit>{unit}</SettingUnit> : null}
      </SettingRow>
    );
  };

  return (
    <Card data-testid="hr-rules-card">
      <CardHeader>
        <CardTitle>{tSafe("hr.rules.title", "Rules")}</CardTitle>
        <CardDescription>
          {tSafe(
            "hr.rules.description",
            "Reminders of your country's labour law. Each is off until you tick it, and each only warns, on the roster, the timesheets and pay runs: nothing is ever stopped.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          {rule(
            "maxDailyHours",
            tSafe("hr.rules.maxDailyHours", "Most hours in a day"),
            tSafe("hr.rules.maxDailyHoursHint", "Warns when someone's shifts or hours on one day add up to more."),
            hours,
            0.5,
          )}
          {rule(
            "maxWeeklyHours",
            tSafe("hr.rules.maxWeeklyHours", "Most hours in a week"),
            tSafe("hr.rules.maxWeeklyHoursHint", "Warns when someone's week, from the day the week starts on (General), adds up to more."),
            hours,
            0.5,
          )}
          {rule(
            "minRestHours",
            tSafe("hr.rules.minRestHours", "Rest between two shifts"),
            tSafe("hr.rules.minRestHoursHint", "Warns when the time from the end of one shift to the start of the next is shorter."),
            hours,
            0.5,
          )}
          {rule(
            "breakRequiredAfterHours",
            tSafe("hr.rules.breakRequiredAfterHours", "Break due after"),
            tSafe("hr.rules.breakRequiredAfterHoursHint", "Warns when someone works longer than this in one go without a break."),
            hours,
            0.5,
          )}
          {rule(
            "minimumHourlyWage",
            tSafe("hr.rules.minimumHourlyWage", "Minimum hourly wage"),
            tSafe(
              "hr.rules.minimumHourlyWageHint",
              "In your currency. A pay run warns when gross pay divided by the hours paid is lower; a monthly salary counts the month's standard hours.",
            ),
            null,
            0.01,
          )}
          {rule(
            "minorMaxDailyHours",
            tSafe("hr.rules.minorMaxDailyHours", "Most hours a day under 18"),
            tSafe("hr.rules.minorMaxDailyHoursHint", "For someone whose date of birth on their HR file makes them under 18 on the day."),
            hours,
            0.5,
          )}
        </SettingList>
      </CardContent>
    </Card>
  );
}
