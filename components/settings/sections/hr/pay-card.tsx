"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { usePayLabels } from "@/components/hr/payroll/pay-ui";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { PAY_FREQUENCIES, type PayFrequency } from "@/lib/hr/hr-values";
import type { PayAccountOptions } from "@/lib/hr/pay-accounts";
import { HR_BOUNDS, HR_PRORATE_BY, normalizeHrSettings, type HrProrateBy } from "@/lib/settings/sections/hr";

const FREQUENCY_FALLBACK: Record<PayFrequency, string> = { monthly: "Monthly", biweekly: "Every two weeks", weekly: "Weekly" };
const PRORATE_FALLBACK: Record<HrProrateBy, string> = { calendar_days: "Calendar days", working_days: "Working days" };
const DEFAULT = "default";

/**
 * Settings → HR → Pay (docs/HRM_PLAN.md §4.15, P15, P23, P24, P26, P29): how
 * often people are paid and when a period starts, how part of a period is
 * paid, absences, overtime, the expense account pay is booked to, and the
 * payslip's email and contents. Overtime is off until one of its two
 * thresholds is set, so nobody's pay changes without the owner choosing it.
 */
export function HrPayCard({ settings, updateField }: HrSettingsCardProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { account } = usePayLabels();
  const hr = normalizeHrSettings(settings.hr);
  const [accounts, setAccounts] = useState<PayAccountOptions | null>(null);

  useEffect(() => {
    let live = true;
    // Read while HR is switched on and saved; until then the default is all there is to choose.
    apiClient
      .get<{ accounts: PayAccountOptions }>("/api/hr/pay-templates/options")
      .then((answer) => live && setAccounts(answer.accounts))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const overtimeOn = hr.overtime.dailyAfterHours !== null || hr.overtime.weeklyAfterHours !== null;
  const salaries = accounts?.expense.find((entry) => entry.id === accounts.defaultExpenseAccountId);
  const threshold = (key: "dailyAfterHours" | "weeklyAfterHours", label: string, hint: string, fallback: number) => {
    const value = hr.overtime[key];
    const bounds = key === "dailyAfterHours" ? HR_BOUNDS.overtimeDailyAfterHours : HR_BOUNDS.overtimeWeeklyAfterHours;
    return (
      <SettingRow inputId={`hr-overtime-${key}`} label={label} hint={hint}>
        <Checkbox
          id={`hr-overtime-${key}-on`}
          checked={value !== null}
          aria-label={label}
          onCheckedChange={(on) => updateField(`hr.overtime.${key}`, on === true ? fallback : null)}
        />
        <NumberInput
          id={`hr-overtime-${key}`}
          className="w-24 tabular-nums"
          min={bounds.min}
          max={bounds.max}
          step={0.5}
          value={value ?? undefined}
          disabled={value === null}
          whenEmpty="keep"
          onValueChange={(next) => {
            if (next !== undefined) updateField(`hr.overtime.${key}`, next);
          }}
        />
        <SettingUnit>{tSafe("admin.settings.hr.pay.hours", "hours")}</SettingUnit>
      </SettingRow>
    );
  };

  return (
    <Card data-testid="hr-pay-card">
      <CardHeader>
        <CardTitle>{tSafe("admin.settings.hr.pay.title", "Pay")}</CardTitle>
        <CardDescription>
          {tSafe(
            "admin.settings.hr.pay.description",
            "How often people are paid, how part of a period is paid, overtime, and the account pay is booked to. posify works out no country's tax: taxes and pensions are lines on each person's pay.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SettingList>
          <SettingRow
            inputId="hr-pay-frequency"
            label={tSafe("admin.settings.hr.pay.defaultFrequency", "Usually paid")}
            hint={tSafe("admin.settings.hr.pay.defaultFrequencyHint", "A new employee's pay frequency; each person's can differ.")}
          >
            <Select value={hr.defaultPayFrequency} onValueChange={(value) => updateField("hr.defaultPayFrequency", value)}>
              <SelectTrigger id="hr-pay-frequency" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAY_FREQUENCIES.map((frequency) => (
                  <SelectItem key={frequency} value={frequency}>
                    {tSafe(`admin.settings.hr.pay.frequency.${frequency}`, FREQUENCY_FALLBACK[frequency])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingRow
            inputId="hr-pay-month-start"
            label={tSafe("admin.settings.hr.pay.monthlyStart", "A monthly period starts on day")}
            hint={tSafe("admin.settings.hr.pay.monthlyStartHint", "1 is the calendar month; 26 runs from the 26th to the 25th of the next month.")}
          >
            <NumberInput
              id="hr-pay-month-start"
              className="w-24 tabular-nums"
              min={HR_BOUNDS.monthlyPeriodStartDay.min}
              max={HR_BOUNDS.monthlyPeriodStartDay.max}
              step={1}
              value={hr.monthlyPeriodStartDay}
              whenEmpty="keep"
              onValueChange={(next) => {
                if (next !== undefined) updateField("hr.monthlyPeriodStartDay", Math.round(next));
              }}
            />
          </SettingRow>
          <SettingRow
            inputId="hr-pay-week-start"
            label={tSafe("admin.settings.hr.pay.weeklyStart", "Weekly and fortnightly periods count from")}
            hint={tSafe("admin.settings.hr.pay.weeklyStartHint", "The first day of any one period; the others follow every 7 or 14 days.")}
          >
            <DateField
              id="hr-pay-week-start"
              value={hr.weeklyPeriodStart ?? ""}
              onChange={(value) => updateField("hr.weeklyPeriodStart", value || null)}
              placeholder={tSafe("admin.settings.hr.pay.notSet", "Not set")}
              endMonth={dayToDate("2035-12-31")}
              yearPicker
            />
          </SettingRow>
          <SettingRow
            inputId="hr-pay-prorate"
            label={tSafe("admin.settings.hr.pay.prorateBy", "Part of a period is paid by")}
            hint={tSafe("admin.settings.hr.pay.prorateByHint", "Someone who joins, leaves or changes rate mid-month gets their monthly pay × their days ÷ the period's days.")}
          >
            <Select value={hr.prorateBy} onValueChange={(value) => updateField("hr.prorateBy", value)}>
              <SelectTrigger id="hr-pay-prorate" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HR_PRORATE_BY.map((value) => (
                  <SelectItem key={value} value={value}>
                    {tSafe(`admin.settings.hr.pay.prorate.${value}`, PRORATE_FALLBACK[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
        </SettingList>

        <SettingList>
          <SettingSwitchItem
            title={tSafe("admin.settings.hr.pay.deductAbsence", "Take unexplained absences off pay")}
            description={tSafe(
              "admin.settings.hr.pay.deductAbsenceDesc",
              "Off: the pay run's draft lists the days absent beside a button that adds the deduction, so nobody's pay is cut without someone choosing it.",
            )}
            checked={hr.deductAbsence}
            onCheckedChange={(on) => updateField("hr.deductAbsence", on)}
          />
        </SettingList>

        <div className="space-y-2">
          <p className="text-sm font-medium">{tSafe("admin.settings.hr.pay.overtimeTitle", "Overtime")}</p>
          <p className="text-muted-foreground text-sm">
            {overtimeOn
              ? tSafe("admin.settings.hr.pay.overtimeOn", "Paid to the employees marked as getting overtime. Hours counted as daily overtime are not counted again for the week.")
              : tSafe("admin.settings.hr.pay.overtimeOff", "Off: tick a day or a week limit to pay overtime. The law differs by country; set your own.")}
          </p>
          <SettingList>
            {threshold("dailyAfterHours", tSafe("admin.settings.hr.pay.dailyAfter", "After hours in a day"), tSafe("admin.settings.hr.pay.dailyAfterHint", "Hours beyond this in one day are overtime."), 8)}
            {threshold("weeklyAfterHours", tSafe("admin.settings.hr.pay.weeklyAfter", "After hours in a week"), tSafe("admin.settings.hr.pay.weeklyAfterHint", "Hours beyond this in one week are overtime."), 48)}
            <SettingRow
              inputId="hr-overtime-multiplier"
              label={tSafe("admin.settings.hr.pay.multiplier", "Overtime pays")}
              hint={tSafe("admin.settings.hr.pay.multiplierHint", "Times an ordinary hour, unless a person has their own overtime rate.")}
            >
              <NumberInput
                id="hr-overtime-multiplier"
                className="w-24 tabular-nums"
                min={HR_BOUNDS.overtimeMultiplier.min}
                max={HR_BOUNDS.overtimeMultiplier.max}
                step={0.25}
                value={hr.overtime.multiplier}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("hr.overtime.multiplier", next);
                }}
              />
              <SettingUnit>×</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="hr-overtime-holiday"
              label={tSafe("admin.settings.hr.pay.holidayMultiplier", "Work on a holiday pays")}
              hint={tSafe("admin.settings.hr.pay.holidayMultiplierHint", "Times an ordinary hour, for hours worked on a holiday.")}
            >
              <NumberInput
                id="hr-overtime-holiday"
                className="w-24 tabular-nums"
                min={HR_BOUNDS.holidayMultiplier.min}
                max={HR_BOUNDS.holidayMultiplier.max}
                step={0.25}
                value={hr.overtime.holidayMultiplier}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("hr.overtime.holidayMultiplier", next);
                }}
              />
              <SettingUnit>×</SettingUnit>
            </SettingRow>
          </SettingList>
        </div>

        <SettingList>
          <SettingRow
            inputId="hr-pay-account"
            label={tSafe("admin.settings.hr.pay.expenseAccount", "Pay is booked to")}
            hint={tSafe("admin.settings.hr.pay.expenseAccountHint", "The expense account of every earning that names none of its own.")}
          >
            <Select value={hr.salaryExpenseAccountId ?? DEFAULT} onValueChange={(value) => updateField("hr.salaryExpenseAccountId", value === DEFAULT ? null : value)}>
              <SelectTrigger id="hr-pay-account" className="w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT}>
                  {salaries && !hr.salaryExpenseAccountId
                    ? tSafe("admin.settings.hr.pay.defaultAccountNamed", "Salaries & wages ({account})", { account: account(salaries) })
                    : tSafe("admin.settings.hr.pay.defaultAccount", "Salaries & wages")}
                </SelectItem>
                {(accounts?.expense ?? []).map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {account(entry)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingSwitchItem
            title={tSafe("admin.settings.hr.pay.payslipEmail", "Email payslips")}
            description={tSafe("admin.settings.hr.pay.payslipEmailDesc", "Each person with an email gets their payslip as a PDF once the pay run is approved.")}
            checked={hr.payslipEmail}
            onCheckedChange={(on) => updateField("hr.payslipEmail", on)}
          />
          <SettingSwitchItem
            title={tSafe("admin.settings.hr.pay.payslipShowEmployer", "Show the business's contributions on payslips")}
            description={tSafe("admin.settings.hr.pay.payslipShowEmployerDesc", "What the business pays on top (a pension share, insurance), listed below the pay.")}
            checked={hr.payslipShowEmployer}
            onCheckedChange={(on) => updateField("hr.payslipShowEmployer", on)}
          />
        </SettingList>
      </CardContent>
    </Card>
  );
}
