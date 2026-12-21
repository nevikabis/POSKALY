import type { VisitKind } from "@/lib/pg/schema";

/**
 * BT T2 Clinic (D-755): what a doctor's consultation costs a patient, decided once at booking and written on the
 * appointment item, so the bill takes exactly what was quoted (docs/business-types/06-clinic.md, "Consultation fee").
 *
 * - **New**: no full-fee visit with this doctor within the follow-up window: the new-patient fee.
 * - **Follow-up**: the patient's last full-fee visit (a "new" one, or one booked before fees existed) with this doctor was
 *   at most `followUpDays` calendar days before, on the branch's clock: the follow-up fee. Follow-ups never extend the
 *   window: it always counts from the last full-fee visit.
 * - **Report**: asked for ("report only"), within `reportDays` of that visit: the report fee. Asked for outside the
 *   window, or for a doctor without a report fee, it is refused with the reason.
 *
 * Pure and client-safe: the caller reads the profile and the last visit.
 */

export interface ConsultationFees {
  newFee: number | null;
  followUpFee: number | null;
  followUpDays: number | null;
  reportFee: number | null;
  reportDays: number | null;
}

export interface LastVisit {
  appointmentId: string;
  /** The visit's own business day on the branch's clock, `YYYY-MM-DD`. */
  day: string;
}

export interface FeeDecision {
  kind: VisitKind;
  fee: number;
  /** The full-fee visit a follow-up or report counts from; null for a new visit. */
  followUpOf: string | null;
  /** Days since that visit (null for a new visit with none on record). */
  daysSince: number | null;
}

export type FeeRefusal = { refused: string };

const dayNumber = (day: string): number => {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / 86_400_000);
};

/** Calendar days from `from` to `to` (both `YYYY-MM-DD`). */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

/**
 * The fee of one consultation booked for `day` (the booking's business day), or null when the doctor prices none (no new
 * fee: the service's own price stands). `asked: "report"` is a report-only visit.
 */
export function decideConsultationFee(fees: ConsultationFees, input: { day: string; lastVisit: LastVisit | null; asked?: "report" | null }): FeeDecision | FeeRefusal | null {
  if (fees.newFee === null) return input.asked === "report" ? { refused: "This doctor has no report fee" } : null;
  const since = input.lastVisit ? daysBetween(input.lastVisit.day, input.day) : null;
  const within = (days: number | null) => since !== null && days !== null && since >= 0 && since <= days;
  if (input.asked === "report") {
    if (fees.reportFee === null || fees.reportDays === null) return { refused: "This doctor has no report fee" };
    if (!within(fees.reportDays)) return { refused: `A report visit is within ${fees.reportDays} days of a full-fee visit with this doctor` };
    return { kind: "report", fee: fees.reportFee, followUpOf: input.lastVisit!.appointmentId, daysSince: since };
  }
  if (fees.followUpFee !== null && within(fees.followUpDays)) return { kind: "follow_up", fee: fees.followUpFee, followUpOf: input.lastVisit!.appointmentId, daysSince: since };
  return { kind: "new", fee: fees.newFee, followUpOf: null, daysSince: since };
}

export function isFeeRefusal(value: FeeDecision | FeeRefusal | null): value is FeeRefusal {
  return value !== null && "refused" in value;
}
