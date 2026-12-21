import { addDays } from "@/lib/dates/business-time";
import type { ProbationStatus } from "@/lib/hr/hr-values";
import { addMonthsToDay } from "@/lib/hr/leave-rules";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";

/**
 * The rules of probation (docs/HRM2_PLAN.md §4.10), pure: when a new file's
 * probation ends, who is still on it, when the reminder is due, whether their
 * leave is held, and what a confirm or an extension may say. The service
 * (lib/hr/probation.ts) and the leave ledger act on what these say; the
 * screens show the same answers. Client-safe.
 */

/** Still on probation: not yet confirmed, and not let go. */
export const ON_PROBATION: readonly ProbationStatus[] = ["on_probation", "extended"];

/** The reason given for an extension, at most this long (as `employees.end_reason`). */
export const PROBATION_REASON_MAX = 200;

export function isOnProbation(status: ProbationStatus): boolean {
  return ON_PROBATION.includes(status);
}

/** The day probation ends: the first day plus Settings → HR's months (31 Jan + 1 month = 28 or 29 Feb). */
export function probationEndFor(hireDate: string, months: number): string {
  return addMonthsToDay(hireDate, months);
}

/**
 * What a new HR file starts with while probation is switched on: on
 * probation until the first day plus the default months. Nothing while it is
 * off, so the file is as today (`probation_status` none).
 */
export function probationStartValues(hr: unknown, hireDate: string): { probationStatus: ProbationStatus; probationEndsOn: string } | null {
  const settings = normalizeHrSettings(hr);
  if (!settings.featureEnabled || !settings.probation.enabled) return null;
  return { probationStatus: "on_probation", probationEndsOn: probationEndFor(hireDate, settings.probation.defaultMonths) };
}

/**
 * Whether the leave ledger holds this person's grants (§4.10 `leaveDuring`
 * off): while they are on probation, and once they failed it. Confirmed, the
 * hold lifts and the next grant posts all they earned from their first day.
 */
export function leaveHeldByProbation(hr: HrSettings, person: { probationStatus: ProbationStatus }): boolean {
  if (!hr.featureEnabled || !hr.probation.enabled || hr.probation.leaveDuring) return false;
  return isOnProbation(person.probationStatus) || person.probationStatus === "failed";
}

/**
 * Whether a held year may be granted after the fact: the person was
 * confirmed after it began, so the hold may be why it has no line. The
 * ledger otherwise leaves a year with no line alone (lib/hr/leave-ledger.ts).
 */
export function releasedAfter(hr: HrSettings, person: { probationStatus: ProbationStatus; confirmedOn: string | null }, yearStart: string): boolean {
  if (!hr.featureEnabled || !hr.probation.enabled || hr.probation.leaveDuring) return false;
  return person.probationStatus === "confirmed" && person.confirmedOn !== null && person.confirmedOn > yearStart;
}

/** The first day the reminder that probation ends is due: `noticeDays` before its end. */
export function probationNoticeFrom(endsOn: string, noticeDays: number): string {
  return addDays(endsOn, -noticeDays);
}

/** Whether the reminder is due today: inside the notice days, or past the end and still undecided. */
export function probationNoticeDue(endsOn: string, today: string, noticeDays: number): boolean {
  return probationNoticeFrom(endsOn, noticeDays) <= today;
}

export type ProbationProblem = "before_hire" | "not_later" | "not_on_probation" | "ended";

/** What is wrong with confirming on `confirmedOn`, or null. */
export function confirmProblem(input: { confirmedOn: string; hireDate: string; status: ProbationStatus; employmentEnded: boolean }): ProbationProblem | null {
  if (input.employmentEnded) return "ended";
  if (!isOnProbation(input.status)) return "not_on_probation";
  if (input.confirmedOn < input.hireDate) return "before_hire";
  return null;
}

/** What is wrong with extending to `endsOn`, or null: it must be later than the end it replaces. */
export function extendProblem(input: { endsOn: string; currentEndsOn: string | null; hireDate: string; status: ProbationStatus; employmentEnded: boolean }): ProbationProblem | null {
  if (input.employmentEnded) return "ended";
  if (!isOnProbation(input.status)) return "not_on_probation";
  if (input.endsOn <= input.hireDate) return "before_hire";
  if (input.currentEndsOn && input.endsOn <= input.currentEndsOn) return "not_later";
  return null;
}

/**
 * What is wrong with putting a file on probation, or moving its end without
 * calling it an extension (a typo fixed, a file from before the switch).
 * Not once they are confirmed or failed: that is a decision already taken.
 */
export function setProblem(input: { endsOn: string; hireDate: string; status: ProbationStatus; employmentEnded: boolean }): ProbationProblem | null {
  if (input.employmentEnded) return "ended";
  if (input.status !== "none" && !isOnProbation(input.status)) return "not_on_probation";
  if (input.endsOn <= input.hireDate) return "before_hire";
  return null;
}
