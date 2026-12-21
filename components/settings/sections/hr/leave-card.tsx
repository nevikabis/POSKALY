"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { SettingList, SettingRow } from "@/components/settings/fields/setting-row";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { normalizeHrSettings, type HrLeaveYear } from "@/lib/settings/sections/hr";

/**
 * Settings → HR → Leave (docs/HRM_PLAN.md §4.15, P20): how leave years run,
 * the calendar's from a chosen month or each person's from their joining day.
 * Grants, accruals and the year-end carry-over all count by it. Leave types
 * and holidays are kept on HR → Leave.
 */
export function HrLeaveCard({ settings, updateField }: HrSettingsCardProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const hr = normalizeHrSettings(settings.hr);
  const monthNames = useMemo(() => {
    const format = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { month: "long", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, index) => format.format(new Date(Date.UTC(2026, index, 1))));
  }, [locale]);

  return (
    <Card data-testid="hr-leave-card">
      <CardHeader>
        <CardTitle>{tSafe("admin.settings.hr.leave.title", "Leave")}</CardTitle>
        <CardDescription>
          {tSafe(
            "admin.settings.hr.leave.description",
            "When a leave year starts: days are granted then, and what is left at its end carries over. Leave types and holidays are kept on HR → Leave.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingRow
            inputId="hr-leave-year"
            label={tSafe("admin.settings.hr.leave.leaveYear", "Leave year")}
            hint={
              hr.leaveYear === "calendar"
                ? tSafe("admin.settings.hr.leave.calendarHint", "Everyone's leave year starts on the same day.")
                : tSafe("admin.settings.hr.leave.hireDateHint", "Each person's leave year starts on the anniversary of the day they joined.")
            }
          >
            <Select value={hr.leaveYear} onValueChange={(value) => updateField("hr.leaveYear", value as HrLeaveYear)}>
              <SelectTrigger id="hr-leave-year" className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="calendar">{tSafe("admin.settings.hr.leave.calendar", "Calendar year")}</SelectItem>
                <SelectItem value="hire_date">{tSafe("admin.settings.hr.leave.hireDate", "From each person's joining day")}</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>
          {hr.leaveYear === "calendar" ? (
            <SettingRow
              inputId="hr-leave-year-start"
              label={tSafe("admin.settings.hr.leave.startMonth", "Starts in")}
              hint={tSafe("admin.settings.hr.leave.startMonthHint", "On the first of this month.")}
            >
              <Select value={String(hr.leaveYearStartMonth)} onValueChange={(value) => updateField("hr.leaveYearStartMonth", Number(value))}>
                <SelectTrigger id="hr-leave-year-start" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {monthNames.map((name, index) => (
                    <SelectItem key={name} value={String(index + 1)}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
          ) : null}
        </SettingList>
      </CardContent>
    </Card>
  );
}
