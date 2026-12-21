"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { AdvanceRecoveryMode, AdvanceStatus, PayItemCalc, PayItemSection, PayType } from "@/lib/hr/hr-values";

/**
 * The words the pay screens share (docs/HRM_PLAN.md P23, P27): the Pay tab of
 * an employee's file, Payroll → Advances and Settings → HR → Pay.
 */

export const PAY_TYPE_FALLBACK: Record<PayType, string> = { monthly: "Monthly", hourly: "Hourly", daily: "Daily" };
export const PAY_PER_FALLBACK: Record<PayType, string> = { monthly: "a month", hourly: "an hour", daily: "a day" };
export const SECTION_FALLBACK: Record<PayItemSection, string> = { earning: "Allowance", deduction: "Deduction", employer: "Employer contribution" };
export const CALC_FALLBACK: Record<PayItemCalc, string> = { fixed: "Fixed amount", percent_of_basic: "% of basic pay", percent_of_gross: "% of gross pay" };
export const RECOVERY_FALLBACK: Record<AdvanceRecoveryMode, string> = {
  next_run: "All from the next pay run",
  per_run: "A set amount each pay run",
  manual: "By hand",
};
export const ADVANCE_STATUS_FALLBACK: Record<AdvanceStatus, string> = { open: "Being taken back", recovered: "Taken back", written_off: "Written off", reversed: "Reversed" };

export const OPEN_BADGE = "border-transparent bg-status-info-soft text-status-info-ink";
export const DONE_BADGE = "border-transparent bg-status-success-soft text-status-success-ink";
export const WARN_BADGE = "border-transparent bg-status-warning-soft text-status-warning-ink";
export const MUTED_BADGE = "border-transparent bg-muted text-muted-foreground";

/** The pay screens' words, the account names of the books, and an account's label. */
export function usePayLabels() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { t, accountName } = useAccountingLabels();
  const payType = useCallback((type: PayType) => tSafe(`hr.pay.types.${type}`, PAY_TYPE_FALLBACK[type]), [tSafe]);
  const payPer = useCallback((type: PayType) => tSafe(`hr.pay.per.${type}`, PAY_PER_FALLBACK[type]), [tSafe]);
  const section = useCallback((value: PayItemSection) => tSafe(`hr.pay.sections.${value}`, SECTION_FALLBACK[value]), [tSafe]);
  const calc = useCallback((value: PayItemCalc) => tSafe(`hr.pay.calcs.${value}`, CALC_FALLBACK[value]), [tSafe]);
  const recovery = useCallback((value: AdvanceRecoveryMode) => tSafe(`hr.advances.recovery.${value}`, RECOVERY_FALLBACK[value]), [tSafe]);
  const advanceStatus = useCallback((value: AdvanceStatus) => tSafe(`hr.advances.status.${value}`, ADVANCE_STATUS_FALLBACK[value]), [tSafe]);
  const account = useCallback(
    (value: { code: string; name: string; systemKey?: string | null } | null | undefined) => (value ? `${value.code} · ${accountName(value as never)}` : "—"),
    [accountName],
  );
  return { t, tSafe, payType, payPer, section, calc, recovery, advanceStatus, account };
}

/** A pay line's value as it reads: an amount, or a percent of basic or gross pay. */
export function itemValueText(item: { calc: PayItemCalc; value: number }, money: (value: number) => string, label: (calc: PayItemCalc) => string): string {
  return item.calc === "fixed" ? money(item.value) : `${item.value}% · ${label(item.calc)}`;
}

/** The later of two days ("YYYY-MM-DD"); empty ones are skipped. */
export function laterDay(...days: Array<string | null | undefined>): string {
  return days.filter((day): day is string => Boolean(day)).sort().at(-1) ?? "";
}
