/**
 * BT Wave 3 Lane H4 Hotel (D-788): a travel agent's commission and statement, pure.
 *
 *   percent     the stay's room revenue × percent / 100 (room nights at their posted amounts; extras and restaurant charges are
 *               not the agent's)
 *   per_night   a fixed amount × room-nights (two rooms for three nights: six)
 *   none        nothing (a company that books at a corporate rate)
 *
 * Rounded to four places as money columns are; the currency's rounding is the posting's.
 */

export interface CommissionTerms {
  commissionBasis: "percent" | "per_night" | "none";
  commissionPercent: number;
  commissionPerNight: number;
}

const round4 = (value: number) => Math.round(value * 10000) / 10000;

export function commissionFor(terms: CommissionTerms, stay: { roomNights: number; revenue: number }): number {
  if (terms.commissionBasis === "percent") return round4((Math.max(0, stay.revenue) * Math.max(0, terms.commissionPercent)) / 100);
  if (terms.commissionBasis === "per_night") return round4(Math.max(0, stay.roomNights) * Math.max(0, terms.commissionPerNight));
  return 0;
}

/** The day a commission accrued at check-out is due: the check-out day plus the agent's terms. */
export function dueDayOf(checkOutDay: string, termsDays: number): string {
  const date = new Date(`${checkOutDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.max(0, Math.trunc(termsDays)));
  return date.toISOString().slice(0, 10);
}

export interface StatementEntry {
  kind: "accrual" | "payment";
  amount: number;
  nights: number;
  revenue: number;
  dueDay: string | null;
}

export interface StatementTotals {
  bookings: number;
  roomNights: number;
  revenue: number;
  accrued: number;
  paid: number;
  /** What is still owed to the agent (never below 0: an overpayment shows as `credit`). */
  due: number;
  credit: number;
  /** Of `due`, what is past its due day on `today`. */
  overdue: number;
}

/** Sums an agent's entries; the overdue share is what the oldest unpaid accruals past their day still hold (paid oldest first). */
export function statementTotals(entries: readonly StatementEntry[], today: string): StatementTotals {
  const accruals = entries.filter((entry) => entry.kind === "accrual");
  const accrued = round4(accruals.reduce((sum, entry) => sum + entry.amount, 0));
  const paid = round4(entries.filter((entry) => entry.kind === "payment").reduce((sum, entry) => sum + entry.amount, 0));
  let left = paid;
  let overdue = 0;
  for (const entry of [...accruals].sort((a, b) => (a.dueDay ?? "").localeCompare(b.dueDay ?? ""))) {
    const covered = Math.min(left, entry.amount);
    left = round4(left - covered);
    const open = round4(entry.amount - covered);
    if (open > 0 && entry.dueDay !== null && entry.dueDay < today) overdue = round4(overdue + open);
  }
  const balance = round4(accrued - paid);
  return {
    bookings: accruals.length,
    roomNights: accruals.reduce((sum, entry) => sum + entry.nights, 0),
    revenue: round4(accruals.reduce((sum, entry) => sum + entry.revenue, 0)),
    accrued,
    paid,
    due: Math.max(0, balance),
    credit: Math.max(0, round4(-balance)),
    overdue,
  };
}
