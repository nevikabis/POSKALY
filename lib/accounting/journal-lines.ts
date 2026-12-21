import { quantizeToCurrency } from "@/lib/intl/money";
import { businessMonth, monthBounds } from "@/lib/dates/business-time";
import type { JournalPartyType } from "@/lib/accounting/journal-sources";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * The pure part of posting: lines checked, rounded, balanced, reversed, and
 * the period-close redirect (PLAN §4.7). No database here, so every rule
 * (lib/accounting/postings.ts) and this file's tests run without one.
 */

/** An account as a rule names it: a system key, or an account the business chose. */
export type AccountRef = { systemKey: SystemAccountKey } | { accountId: string };

export interface JournalLineInput {
  account: AccountRef;
  debit?: number;
  credit?: number;
  memo?: string;
  partyType?: JournalPartyType | null;
  partyId?: string | null;
  locationId?: string | null;
}

/** A line with its amount rounded to the currency and exactly one side set. */
export interface NormalizedLine extends Omit<JournalLineInput, "debit" | "credit"> {
  debit: number;
  credit: number;
}

export class JournalUnbalancedError extends Error {
  readonly code = "JOURNAL_UNBALANCED";
  constructor(
    readonly debit: number,
    readonly credit: number,
  ) {
    super(`The journal does not balance: debits ${debit}, credits ${credit}`);
    this.name = "JournalUnbalancedError";
  }
}

/** A journal that must not be moved out of a closed period (one typed by hand) and falls in one. */
export class ClosedPeriodError extends Error {
  readonly code = "PERIOD_CLOSED";
  constructor(readonly closedThrough: Date) {
    super(`The books are closed through ${closedThrough.toISOString()}`);
    this.name = "ClosedPeriodError";
  }
}

export class JournalLineError extends Error {
  readonly code = "JOURNAL_LINE_INVALID";
  constructor(
    readonly index: number,
    message: string,
  ) {
    super(`Line ${index + 1}: ${message}`);
    this.name = "JournalLineError";
  }
}

/** Minor units at six decimals: exact enough to compare sums of rounded money. */
const units = (amount: number) => Math.round(amount * 1e6);

/**
 * Rounds each line to the currency, turns a negative amount into the other
 * side (a rule may compute "−5 debit"), drops lines that round to nothing,
 * and refuses anything else that is not one positive side.
 */
export function normalizeLines(lines: readonly JournalLineInput[], currency: string): NormalizedLine[] {
  const out: NormalizedLine[] = [];
  lines.forEach((line, index) => {
    const debit = Number(line.debit ?? 0);
    const credit = Number(line.credit ?? 0);
    if (!Number.isFinite(debit) || !Number.isFinite(credit)) {
      throw new JournalLineError(index, "the amount is not a number");
    }
    // A line is one side: net the two the rule gave and keep the sign.
    const net = quantizeToCurrency(debit - credit, currency);
    if (debit !== 0 && credit !== 0) {
      throw new JournalLineError(index, "a line is a debit or a credit, not both");
    }
    if (net === 0) return;
    out.push({
      ...line,
      debit: net > 0 ? net : 0,
      credit: net < 0 ? -net : 0,
    });
  });
  return out;
}

export function lineTotals(lines: readonly { debit: number; credit: number }[]): { debit: number; credit: number } {
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    debit += units(line.debit);
    credit += units(line.credit);
  }
  return { debit: debit / 1e6, credit: credit / 1e6 };
}

/** Throws unless Σ debit = Σ credit exactly (after rounding each line). */
export function assertBalanced(lines: readonly { debit: number; credit: number }[]): number {
  const { debit, credit } = lineTotals(lines);
  if (units(debit) !== units(credit)) throw new JournalUnbalancedError(debit, credit);
  return debit;
}

/**
 * Gap 6 (branch scope audit): each branch's lines balance on their own.
 *
 * A journal whose lines sit at more than one branch (money taken at one
 * branch for another's due, a transfer, a bill paid from another branch's
 * cash) gets, for each branch left out of balance, a line on `inter_branch`
 * that balances it: a debit there is due from the other branches, a credit
 * due to them. Lines with no branch (a business-wide bank account, equity)
 * count as one more place, the head office. The lines returned net to zero
 * because the journal's did, so the journal stays balanced; a journal at one
 * place gets none. They are derived from the others, never typed or ruled.
 */
export function interBranchLines(lines: readonly NormalizedLine[], currency: string): NormalizedLine[] {
  const net = new Map<string, number>();
  for (const line of lines) {
    const place = line.locationId ? String(line.locationId) : "";
    net.set(place, (net.get(place) ?? 0) + units(line.debit) - units(line.credit));
  }
  if (net.size < 2) return [];
  const out: NormalizedLine[] = [];
  for (const [place, amount] of net) {
    const value = quantizeToCurrency(Math.abs(amount) / 1e6, currency);
    if (value === 0) continue;
    out.push({
      account: { systemKey: "inter_branch" },
      debit: amount < 0 ? value : 0,
      credit: amount > 0 ? value : 0,
      memo: amount > 0 ? "due to other branches" : "due from other branches",
      locationId: place || null,
    });
  }
  return out;
}

/** The lines of a reversal: every debit a credit and every credit a debit. */
export function reverseLines<T extends { debit: number; credit: number }>(lines: readonly T[]): T[] {
  return lines.map((line) => ({ ...line, debit: line.credit, credit: line.debit }));
}

/**
 * Where a journal may be dated.
 *
 * A journal for a closed period is not refused (that would lose the money
 * event) and not dated into the closed month either (that would move a
 * figure someone has filed). It lands on the first instant after the close,
 * keeping where it belonged, so the correction shows in the open period and
 * the closed one still reads as it did.
 */
export function applyPeriodClose(
  date: Date,
  closedThrough: Date | null,
): { date: Date; redirected: boolean } {
  if (!closedThrough || date.getTime() > closedThrough.getTime()) return { date, redirected: false };
  return { date: new Date(closedThrough.getTime() + 1), redirected: true };
}

/**
 * Whether a date is before the business month `now` is in. Only a month that
 * has ended is ever closed, so a date in this month (or later) never falls in
 * a closed period; one dated back (a late document, a correction dated with
 * what it corrects) may, and is checked against the closes in the database.
 */
export function datedBeforeThisMonth(date: Date, now: Date, timezone: string): boolean {
  return date.getTime() < monthBounds(businessMonth(now, timezone), timezone).from.getTime();
}

/** A key read as a sentence: `sale:64ab…:void`. Never a clock or a counter. */
export function journalKey(...parts: unknown[]): string {
  return parts
    .filter((part) => part !== undefined && part !== null && part !== "")
    .map(String)
    .join(":");
}
