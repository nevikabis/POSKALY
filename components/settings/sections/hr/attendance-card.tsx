"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, HR_ROUNDING_MINUTES, normalizeHrSettings } from "@/lib/settings/sections/hr";

/**
 * Settings → HR → Time & attendance (docs/HRM_PLAN.md §4.15, P10–P14): where
 * people may clock in, when an entry left open turns "clock out missing", the
 * grace before someone is late, rounding, and how breaks are paid.
 */
export function HrAttendanceCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const minutes = tSafe("admin.settings.hr.attendance.minutes", "minutes");
  const hours = tSafe("admin.settings.hr.attendance.hours", "hours");

  return (
    <Card data-testid="hr-attendance-card">
      <CardHeader>
        <CardTitle>{tSafe("admin.settings.hr.attendance.title", "Time & attendance")}</CardTitle>
        <CardDescription>
          {tSafe(
            "admin.settings.hr.attendance.description",
            "How the time clock at the POS works: where people clock in, when they count as late, and how breaks are paid.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingSwitchItem
            title={tSafe("admin.settings.hr.attendance.clockAnyBranch", "Clock in at any branch")}
            description={tSafe(
              "admin.settings.hr.attendance.clockAnyBranchDesc",
              "Off: people clock in only at their home branch or the other branches on their HR file.",
            )}
            checked={hr.clockAnyBranch}
            onCheckedChange={(on) => updateField("hr.clockAnyBranch", on)}
          />
          <SettingRow
            inputId="hr-missing-clock-out"
            label={tSafe("admin.settings.hr.attendance.missingClockOut", "Clock out missing after")}
            hint={tSafe(
              "admin.settings.hr.attendance.missingClockOutHint",
              "An entry still open this long (or open from an earlier day) is marked \"clock out missing\" and counts no hours until a manager fixes it. posify never makes up the time.",
            )}
          >
            <NumberInput
              id="hr-missing-clock-out"
              className="w-24 tabular-nums"
              min={HR_BOUNDS.missingClockOutHours.min}
              max={HR_BOUNDS.missingClockOutHours.max}
              step={1}
              value={hr.missingClockOutHours}
              whenEmpty="keep"
              onValueChange={(next) => {
                if (next !== undefined) updateField("hr.missingClockOutHours", Math.round(next));
              }}
            />
            <SettingUnit>{hours}</SettingUnit>
          </SettingRow>
          <SettingRow
            inputId="hr-grace-minutes"
            label={tSafe("admin.settings.hr.attendance.grace", "Grace before late")}
            hint={tSafe(
              "admin.settings.hr.attendance.graceHint",
              "Arriving within this many minutes of the shift's start is on time; later, the lateness counts from the start. The same applies to leaving early.",
            )}
          >
            <NumberInput
              id="hr-grace-minutes"
              className="w-24 tabular-nums"
              min={HR_BOUNDS.graceMinutes.min}
              max={HR_BOUNDS.graceMinutes.max}
              step={1}
              value={hr.graceMinutes}
              whenEmpty="keep"
              onValueChange={(next) => {
                if (next !== undefined) updateField("hr.graceMinutes", Math.round(next));
              }}
            />
            <SettingUnit>{minutes}</SettingUnit>
          </SettingRow>
          <SettingRow
            inputId="hr-rounding"
            label={tSafe("admin.settings.hr.attendance.rounding", "Round clock times")}
            hint={tSafe(
              "admin.settings.hr.attendance.roundingHint",
              "When hours are counted, each clock time goes to the nearest step. The times kept stay exact.",
            )}
          >
            <Select value={String(hr.roundingMinutes)} onValueChange={(value) => updateField("hr.roundingMinutes", Number(value))}>
              <SelectTrigger id="hr-rounding" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HR_ROUNDING_MINUTES.map((step) => (
                  <SelectItem key={step} value={String(step)}>
                    {step === 0
                      ? tSafe("admin.settings.hr.attendance.roundingNone", "No rounding")
                      : tSafe("admin.settings.hr.attendance.roundingTo", "Nearest {minutes} minutes", { minutes: step })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingRow
            inputId="hr-paid-break"
            label={tSafe("admin.settings.hr.attendance.paidBreak", "Paid break")}
            hint={tSafe(
              "admin.settings.hr.attendance.paidBreakHint",
              "Breaks up to this many minutes a shift are paid; the rest is not. 0: no break is paid.",
            )}
          >
            <NumberInput
              id="hr-paid-break"
              className="w-24 tabular-nums"
              min={HR_BOUNDS.paidBreakMinutes.min}
              max={HR_BOUNDS.paidBreakMinutes.max}
              step={5}
              value={hr.paidBreakMinutes}
              whenEmpty="keep"
              onValueChange={(next) => {
                if (next !== undefined) updateField("hr.paidBreakMinutes", Math.round(next));
              }}
            />
            <SettingUnit>{minutes}</SettingUnit>
          </SettingRow>
          <SettingSwitchItem
            title={tSafe("admin.settings.hr.attendance.autoBreak", "Take a break off a long shift without one")}
            description={tSafe(
              "admin.settings.hr.attendance.autoBreakDesc",
              "When someone works longer than the hours below and took no break, the minutes below come off their hours.",
            )}
            checked={hr.autoBreak.enabled}
            onCheckedChange={(on) => updateField("hr.autoBreak", { ...hr.autoBreak, enabled: on })}
          />
          {hr.autoBreak.enabled ? (
            <>
              <SettingRow inputId="hr-auto-break-after" label={tSafe("admin.settings.hr.attendance.autoBreakAfter", "On shifts longer than")}>
                <NumberInput
                  id="hr-auto-break-after"
                  className="w-24 tabular-nums"
                  min={HR_BOUNDS.autoBreakAfterHours.min}
                  max={HR_BOUNDS.autoBreakAfterHours.max}
                  step={0.5}
                  value={hr.autoBreak.afterHours}
                  whenEmpty="keep"
                  onValueChange={(next) => {
                    if (next !== undefined) updateField("hr.autoBreak", { ...hr.autoBreak, afterHours: next });
                  }}
                />
                <SettingUnit>{hours}</SettingUnit>
              </SettingRow>
              <SettingRow inputId="hr-auto-break-minutes" label={tSafe("admin.settings.hr.attendance.autoBreakMinutes", "Take off")}>
                <NumberInput
                  id="hr-auto-break-minutes"
                  className="w-24 tabular-nums"
                  min={HR_BOUNDS.autoBreakMinutes.min}
                  max={HR_BOUNDS.autoBreakMinutes.max}
                  step={5}
                  value={hr.autoBreak.minutes}
                  whenEmpty="keep"
                  onValueChange={(next) => {
                    if (next !== undefined) updateField("hr.autoBreak", { ...hr.autoBreak, minutes: Math.round(next) });
                  }}
                />
                <SettingUnit>{minutes}</SettingUnit>
              </SettingRow>
            </>
          ) : null}
        </SettingList>
      </CardContent>
    </Card>
  );
}
