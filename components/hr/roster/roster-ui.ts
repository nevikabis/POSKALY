"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useLabourWarningText } from "@/components/hr/labour-warning-text";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { DAY_PATTERN } from "@/lib/dates/business-time";
import type { HrColour } from "@/lib/hr/hr-values";
import type { RosterIssue } from "@/lib/hr/roster-rules";

/**
 * What the roster's screens share (docs/HRM_PLAN.md §4.5): the eight colours
 * as classes, days in the reader's language, and the words of a check's
 * issues.
 */

/** A shift chip's colours, by its template's colour. */
export const COLOUR_CHIP: Record<HrColour, string> = {
  gray: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink",
  red: "border-status-danger-line bg-status-danger-soft text-status-danger-ink",
  orange: "border-orange-300 bg-orange-50 text-orange-900 dark:border-orange-800 dark:bg-orange-950 dark:text-orange-100",
  yellow: "border-status-warning-line bg-status-warning-soft text-status-warning-ink",
  green: "border-status-success-line bg-status-success-soft text-status-success-ink",
  teal: "border-status-cyan-line bg-status-cyan-soft text-status-cyan-ink",
  blue: "border-status-info-line bg-status-info-soft text-status-info-ink",
  purple: "border-status-violet-line bg-status-violet-soft text-status-violet-ink",
};

/** A colour's swatch, for the template picker. */
export const COLOUR_SWATCH: Record<HrColour, string> = {
  gray: "bg-slate-400",
  red: "bg-status-danger",
  orange: "bg-orange-500",
  yellow: "bg-yellow-400",
  green: "bg-status-success",
  teal: "bg-status-cyan",
  blue: "bg-status-info",
  purple: "bg-status-violet",
};

// i18n-prefix: hr.roster.colours.
export const COLOUR_FALLBACK: Record<HrColour, string> = {
  gray: "Grey",
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  teal: "Teal",
  blue: "Blue",
  purple: "Purple",
};

const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** Days in the reader's language: "Mon", "Mon 2 Nov", "2 Nov 2026", "2 – 8 Nov 2026". */
export function useDayFormat() {
  const locale = useLocale();
  const tag = `${locale}-u-nu-latn`;
  return {
    weekday: (day: string) => new Intl.DateTimeFormat(tag, { weekday: "short", timeZone: "UTC" }).format(asDate(day)),
    dayMonth: (day: string) => new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", timeZone: "UTC" }).format(asDate(day)),
    long: (day: string) => new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(asDate(day)),
    range: (from: string, to: string) =>
      new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
        .formatRange(asDate(from), asDate(to))
        .replace(/[  ]/g, " "),
  };
}

/** Hours as "7.5" in the reader's digits' grouping, at most two decimals. */
export function useHoursFormat() {
  const locale = useLocale();
  return useCallback((minutes: number) => new Intl.NumberFormat(`${locale}-u-nu-latn`, { maximumFractionDigits: 2 }).format(minutes / 60), [locale]);
}

// i18n-prefix: hr.roster.issues.
const ISSUE_FALLBACK: Record<string, string> = {
  overlap: "{employee} already has a shift {otherTime} on {otherDay} at {otherBranch}, at the same time as {time} on {day}",
  on_leave: "{employee} is on leave ({leaveType}) on {day}",
  holiday: "{day} is a holiday ({holiday})",
  not_their_branch: "{employee} does not usually work at {branch}",
  elsewhere_same_day: "{employee} also works at {otherBranch} on {day} ({otherTime})",
  not_employed: "{employee} is not employed on {day}",
  // HRM2 W2-C (docs/HRM2_PLAN.md §4.16).
  unavailable: "{employee} said they cannot work {time} on {day}",
};

/**
 * The sentence for an issue of the publish check: `hr.roster.issues.<kind>`
 * with its params (days in the reader's language), else the issue's own
 * English message. A kind added later (W3-B) needs only its words.
 */
export function useIssueText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { long } = useDayFormat();
  const labourText = useLabourWarningText();
  return useCallback(
    (issue: RosterIssue) => {
      const labour = labourText(issue);
      if (labour !== null) return labour;
      const params = Object.fromEntries(
        Object.entries(issue.params).map(([name, value]) => [name, typeof value === "string" && DAY_PATTERN.test(value) ? long(value) : value]),
      );
      return tSafe(`hr.roster.issues.${issue.kind}`, ISSUE_FALLBACK[issue.kind] ?? issue.message, params);
    },
    [tSafe, long, labourText],
  );
}

/** The roster's own error answers that carry the check (409 with `{ blocking, warnings }`). */
export function issuesOf(details: Record<string, unknown> | undefined): { blocking: RosterIssue[]; warnings: RosterIssue[] } | null {
  if (!details || !Array.isArray(details.blocking)) return null;
  return { blocking: details.blocking as RosterIssue[], warnings: Array.isArray(details.warnings) ? (details.warnings as RosterIssue[]) : [] };
}
