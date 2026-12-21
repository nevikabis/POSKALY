"use client";

import { useCallback, useState } from "react";
import { useLocale } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useLabourWarningText } from "@/components/hr/labour-warning-text";
import type { PayFrequency, PayRunLineStatus, PayRunStatus, PayRunWarning } from "@/lib/hr/hr-values";
import { PAY_ITEM_NAMES } from "@/lib/hr/pay-calc";
import { LATE_ITEM_NAMES } from "@/lib/hr/pay-steps/late";
import { TAX_LINE_NAME } from "@/lib/hr/pay-steps/tax";
import { DONE_BADGE, MUTED_BADGE, OPEN_BADGE, usePayLabels, WARN_BADGE } from "./pay-ui";

/**
 * The words the pay run screens share (docs/HRM_PLAN.md P24–P30): HR →
 * Payroll → Pay runs, a pay run's page, and an employee's Payslips tab.
 */

export const RUN_STATUS_FALLBACK: Record<PayRunStatus, string> = {
  draft: "Draft",
  in_review: "In review",
  approved: "Approved",
  part_paid: "Part paid",
  paid: "Paid",
  void: "Void",
};
export const LINE_STATUS_FALLBACK: Record<PayRunLineStatus, string> = { unpaid: "Not paid", part_paid: "Part paid", paid: "Paid" };
export const FREQUENCY_FALLBACK: Record<PayFrequency, string> = { monthly: "Monthly", biweekly: "Every two weeks", weekly: "Weekly" };
export const RUN_STATUS_BADGE: Record<PayRunStatus, string> = {
  draft: WARN_BADGE,
  in_review: WARN_BADGE,
  approved: OPEN_BADGE,
  part_paid: OPEN_BADGE,
  paid: DONE_BADGE,
  void: MUTED_BADGE,
};
export const LINE_STATUS_BADGE: Record<PayRunLineStatus, string> = { unpaid: MUTED_BADGE, part_paid: OPEN_BADGE, paid: DONE_BADGE };

const ITEM_FALLBACK: Record<keyof typeof PAY_ITEM_NAMES, string> = { ...PAY_ITEM_NAMES };
const ITEM_KEYS = new Map<string, keyof typeof PAY_ITEM_NAMES>(Object.entries(PAY_ITEM_NAMES).map(([key, name]) => [name, key as keyof typeof PAY_ITEM_NAMES]));
/** HRM2 (W1-B): the late rule's own lines (lib/hr/pay-steps/late.ts). */
const LATE_ITEM_KEYS = new Map<string, keyof typeof LATE_ITEM_NAMES>(Object.entries(LATE_ITEM_NAMES).map(([key, name]) => [name, key as keyof typeof LATE_ITEM_NAMES]));
const LATE_WARNING_FALLBACK: Record<string, string> = {
  late_deduction: "{name}: late {days, plural, one {# day} other {# days}}; the late rule would take {amount} off.",
  early_deduction: "{name}: left early {days, plural, one {# day} other {# days}}; the rule would take {amount} off.",
};

const WARNING_FALLBACK: Record<string, string> = {
  no_rate: "{name} ({code}) has no pay rate in this period: set one on their Pay tab, then work the pay run out again.",
  already_paid: "{name} ({code}) is already on {number} for this period.",
  no_expense_account: "There is no account to book pay to: choose one in Settings → HR → Pay.",
  absent: "{name}: absent {days} days with a shift and no leave.",
  missing_out: "{name}: {count} time entries with no clock out pay nothing until they are fixed.",
  unconfirmed: "{name}: {count} offline time entries are still to be confirmed.",
  unapproved: "{name}: {count} time entries are not approved on the timesheet yet.",
  net_negative: "{name}: deductions are more than the pay (net {amount}).",
  advance_short: "{name}: {left} of {number} could not be taken back this time; the next pay run takes it.",
  // HRM2 §4.7: worded under hr.tax.warnings.
  tax_no_year: "{name}: no active tax year covers {day}, so no income tax was kept back. Set one up in HR → Payroll → Tax.",
  tax_short: "{name}: {left} of the income tax could not be kept back, the pay is too low; the next pay run makes it up.",
};

/** The pay run screens' words. */
export function usePayRunLabels() {
  const labels = usePayLabels();
  const { tSafe } = labels;
  const money = useMoney();
  const labourText = useLabourWarningText();
  const runStatus = useCallback((status: PayRunStatus) => tSafe(`hr.payRuns.status.${status}`, RUN_STATUS_FALLBACK[status]), [tSafe]);
  const lineStatus = useCallback((status: PayRunLineStatus) => tSafe(`hr.payRuns.lineStatus.${status}`, LINE_STATUS_FALLBACK[status]), [tSafe]);
  const frequency = useCallback((value: PayFrequency) => tSafe(`hr.payRuns.frequency.${value}`, FREQUENCY_FALLBACK[value]), [tSafe]);
  /** A payslip line's words: an auto line by what it is, a typed one by its own name. */
  const itemLabel = useCallback(
    (item: { name: string; source: string }) => {
      if (item.source !== "auto") return item.name;
      const advance = /^Advance (\S+)$/.exec(item.name);
      if (advance) return tSafe("hr.payslip.items.advance", "Advance {number}", { number: advance[1]! });
      if (item.name === TAX_LINE_NAME) return tSafe("hr.tax.payslipLine", "Income tax");
      const key = ITEM_KEYS.get(item.name);
      if (key) return tSafe(`hr.payslip.items.${key}`, ITEM_FALLBACK[key]);
      const late = LATE_ITEM_KEYS.get(item.name);
      return late ? tSafe(`hr.lateRule.items.${late}`, LATE_ITEM_NAMES[late]) : item.name;
    },
    [tSafe],
  );
  const warning = useCallback(
    (entry: PayRunWarning & { name?: string }) => {
      const labour = labourText({ kind: entry.kind, params: { name: entry.name ?? "", ...(entry.params ?? {}) } });
      if (labour !== null) return labour;
      const params: Record<string, string | number> = { name: entry.name ?? "", ...(entry.params ?? {}) };
      if (typeof params.amount === "number") params.amount = money(params.amount);
      if (typeof params.left === "number") params.left = money(params.left);
      if (LATE_WARNING_FALLBACK[entry.kind]) return tSafe(`hr.lateRule.warnings.${entry.kind}`, LATE_WARNING_FALLBACK[entry.kind]!, params);
      // i18n-prefix: hr.tax.warnings.
      const key = entry.kind.startsWith("tax_") ? `hr.tax.warnings.${entry.kind}` : `hr.payRuns.warnings.${entry.kind}`;
      return tSafe(key, WARNING_FALLBACK[entry.kind] ?? entry.kind, params);
    },
    [tSafe, money, labourText],
  );
  return { ...labels, money, runStatus, lineStatus, frequency, itemLabel, warning };
}

/** "1 Jun – 30 Jun 2027" in the reader's language. */
export function usePeriodText() {
  const locale = useLocale();
  return useCallback(
    (from: string, to: string) => {
      try {
        const format = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
        const at = (day: string) => new Date(`${day}T00:00:00Z`);
        return format.formatRange(at(from), at(to));
      } catch {
        return `${from} – ${to}`;
      }
    },
    [locale],
  );
}

/** Hours and minutes from minutes: "7:44". */
export function hoursText(minutes: number): string {
  const whole = Math.round(minutes);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Downloads a file a route answers with (a PDF or a CSV); says so when the server cannot print PDFs. */
export function useFileDownload() {
  const { tSafe } = usePayLabels();
  const locale = useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const download = useCallback(
    async (url: string, id: string, query: Record<string, string> = {}) => {
      setBusy(id);
      try {
        const search = new URLSearchParams({ ...query, ...(url.includes("/payslips") ? { locale } : {}) });
        const response = await fetch(`${url}${search.size ? `?${search.toString()}` : ""}`, { credentials: "same-origin" });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { code?: string; error?: { code?: string; message?: string }; message?: string } | null;
          toast.error(
            (body?.code ?? body?.error?.code) === "PDF_UNAVAILABLE"
              ? tSafe("hr.payRuns.pdfUnavailable", "PDFs cannot be made on this server: Chrome is not installed there.")
              : (body?.error?.message ?? body?.message ?? tSafe("hr.payRuns.downloadFailed", "The file could not be made")),
          );
          return;
        }
        const blob = await response.blob();
        const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "file";
        const href = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = href;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(href), 10_000);
      } catch {
        toast.error(tSafe("hr.payRuns.downloadFailed", "The file could not be made"));
      } finally {
        setBusy(null);
      }
    },
    [locale, tSafe],
  );
  return { busy, download };
}
