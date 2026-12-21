"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { HrColour, LeaveAccrual, LeaveRequestStatus } from "@/lib/hr/hr-values";
import type { LeaveProblem } from "@/lib/hr/leave-rules";
import { cn } from "@/lib/utils";

/**
 * What the leave screens share (docs/HRM_PLAN.md §4.6): the words for days,
 * dates, statuses and problems; the leave types' colours; and the setup the
 * Leave page and an employee's Leave tab start from (GET /api/hr/leave).
 */

/** A leave type's colour as a chip, a bar in the calendar and a dot. */
export const LEAVE_COLOURS: Record<HrColour, { chip: string; bar: string; dot: string }> = {
  gray: { chip: "bg-status-neutral-soft text-status-neutral-ink", bar: "bg-slate-400", dot: "bg-status-neutral" },
  red: { chip: "bg-status-danger-soft text-status-danger-ink", bar: "bg-red-400", dot: "bg-status-danger" },
  orange: { chip: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200", bar: "bg-orange-400", dot: "bg-orange-500" },
  yellow: { chip: "bg-status-warning-soft text-status-warning-ink", bar: "bg-yellow-400", dot: "bg-status-warning" },
  green: { chip: "bg-status-success-soft text-status-success-ink", bar: "bg-status-success", dot: "bg-status-success" },
  teal: { chip: "bg-status-cyan-soft text-status-cyan-ink", bar: "bg-status-cyan", dot: "bg-status-cyan" },
  blue: { chip: "bg-status-info-soft text-status-info-ink", bar: "bg-status-info", dot: "bg-status-info" },
  purple: { chip: "bg-status-violet-soft text-status-violet-ink", bar: "bg-status-violet", dot: "bg-status-violet" },
};

export function ColourDot({ colour, className }: { colour: HrColour; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-full", LEAVE_COLOURS[colour].dot, className)} />;
}

/** The words of the leave screens, in the reader's language. */
export function useLeaveText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  return useMemo(() => {
    const dateFormat = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    const shortFormat = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", timeZone: "UTC" });
    const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
    const day = (value: string) => dateFormat.format(dateOf(value));
    return {
      tSafe,
      locale,
      day,
      /** "10 Mar – 12 Mar 2027", or one day. */
      range: (from: string, to: string) => (from === to ? day(from) : `${from.slice(0, 4) === to.slice(0, 4) ? shortFormat.format(dateOf(from)) : day(from)} – ${day(to)}`),
      days: (count: number) => tSafe("hr.leave.days", "{count, plural, one {# day} other {# days}}", { count }),
      status: (status: LeaveRequestStatus) => {
        switch (status) {
          case "pending":
            return tSafe("hr.leave.status.pending", "Pending");
          case "approved":
            return tSafe("hr.leave.status.approved", "Approved");
          case "rejected":
            return tSafe("hr.leave.status.rejected", "Refused");
          case "cancelled":
            return tSafe("hr.leave.status.cancelled", "Cancelled");
        }
      },
      accrual: (accrual: LeaveAccrual) =>
        accrual === "upfront" ? tSafe("hr.leave.types.upfront", "All at the start of the year") : tSafe("hr.leave.types.monthly", "A twelfth each month"),
      problem: (problem: LeaveProblem) => {
        const params = problem.params ?? {};
        switch (problem.kind) {
          case "noWorkingDays":
            return tSafe("hr.leave.problems.noWorkingDays", "None of those days is a working day for them.");
          case "overlap":
            return tSafe("hr.leave.problems.overlap", "They already have leave on one of those days.");
          case "notEnough":
            return tSafe("hr.leave.problems.notEnough", "Only {available} left; this takes {days}.", { available: params.available ?? 0, days: params.days ?? 0 });
          case "belowZero":
            return tSafe("hr.leave.problems.belowZero", "This takes the balance below zero ({available} left, {days} asked for).", {
              available: params.available ?? 0,
              days: params.days ?? 0,
            });
          case "documentNeeded":
            return tSafe("hr.leave.problems.documentNeeded", "Leave longer than {days} days asks for a document: keep it in their file's Documents.", {
              days: params.days ?? 0,
            });
          case "notEmployed":
            return tSafe("hr.leave.problems.notEmployed", "They are not employed on all of those days.");
          case "crossesYear":
            return tSafe("hr.leave.problems.crossesYear", "The days fall in two leave years. Enter one request for each year.");
          case "payRunLocked":
            return tSafe("hr.leave.problems.payRunLocked", "Pay run {number} is approved for those days, so their leave there cannot change.", {
              number: String(params.number ?? ""),
            });
          case "inactiveType":
            return tSafe("hr.leave.problems.inactiveType", "That leave type is switched off.");
        }
      },
      error: (error: unknown) => describeApiError(error, tSafe("hr.leave.failed", "That did not work. Try again.")),
    };
  }, [locale, tSafe]);
}

export type LeaveText = ReturnType<typeof useLeaveText>;

const STATUS_TONE: Record<LeaveRequestStatus, string> = {
  pending: "bg-status-warning-soft text-status-warning-ink",
  approved: "bg-status-success-soft text-status-success-ink",
  rejected: "bg-status-danger-soft text-status-danger-ink",
  cancelled: "bg-muted text-muted-foreground",
};

export function LeaveStatusBadge({ status }: { status: LeaveRequestStatus }) {
  const text = useLeaveText();
  return (
    <Badge variant="outline" className={cn("border-transparent", STATUS_TONE[status])}>
      {text.status(status)}
    </Badge>
  );
}

/** A leave type as the screens use it (GET /api/hr/leave). */
export interface LeaveTypeOption {
  id: string;
  name: string;
  paid: boolean;
  yearlyDays: number;
  accrual: LeaveAccrual;
  carryOverMaxDays: number | null;
  allowNegative: boolean;
  documentAfterDays: number | null;
  colour: HrColour;
  position: number;
  isActive: boolean;
}

export interface LeaveSetup {
  types: LeaveTypeOption[];
  branches: { id: string; name: string }[];
  employees: { id: string; name: string; code: string; homeLocationId: string; status: string }[];
  /** The viewer works at every branch: they may change the leave types and holidays for every branch. */
  wholeBusiness: boolean;
}

/** The setup the leave screens start from, and a way to read it again after a change. */
export function useLeaveSetup() {
  const [setup, setSetup] = useState<LeaveSetup | null>(null);
  const [error, setError] = useState<unknown>(null);
  const reload = useCallback(async () => {
    try {
      setSetup(await apiClient.get<LeaveSetup>("/api/hr/leave"));
      setError(null);
    } catch (caught) {
      setError(caught);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { setup, error, reload };
}

