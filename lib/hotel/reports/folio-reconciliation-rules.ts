import type { HotelMoneyEventKind } from "@/lib/pg/schema";

/**
 * BT Wave 3 Lane H6 (D-790): the folio reconciliation's pure sums (no database), so the report, the export and the tests agree.
 *
 *   room nights     the nights sold (each active room night of an in-house or checked-out stay, slept before today, at its
 *                   posted amount) against the room-night revenue on the folios (the open room-night lines naming it: a line
 *                   moved or split counts once, a reversed one not at all)
 *   final bills     each billed folio's final total against its sale's total (the sale path's figure; a voided or missing
 *                   sale is a difference)
 *   billed lines    the folio lines each final sale billed against that sale's subtotal (its custom lines' sum before tax)
 *   guest ledger    the journal's balance of 2390 (Guest deposits and folios) against the hotel's money rows signed as they
 *                   post (deposits and payments credited, charges billed debited, voids and refunds back), and those rows
 *                   against the open folios' credit (paid + deposits held − charges billed) and the deposits still held
 *
 * A difference under half a cent is no difference.
 */

/** How each money row moves the guest ledger's credit balance (hotel-money-postings.ts). */
export const LEDGER_SIGN: Readonly<Record<HotelMoneyEventKind, 1 | -1 | 0>> = {
  deposit_charge: 1,
  deposit_refund: -1,
  folio_payment: 1,
  folio_refund: -1,
  room_charge: -1,
  room_charge_void: 1,
  final_bill: -1,
  transfer: 0,
  // BT Wave 3 merge: H4's (D-788) booking prepaid to an OTA credits the guest ledger as a payment does (Dr OTA receivable), and
  // the folio's own sums count it as paid (folio-store.ts), so both sides of the check agree.
  ota_prepaid: 1,
  // HC lane E (D-814): an opening balance signs by its direction (signOf): an old advance names its deposit (+1), an old due not (−1).
  opening_balance: 0,
};

export const round4 = (value: number) => Math.round((value + Number.EPSILON) * 10000) / 10000;

/** HC lane E (D-814): how one money row moves the guest ledger's credit balance (pure). */
export function signOf(event: { kind: HotelMoneyEventKind; depositId?: string | null }): number {
  if (event.kind === "opening_balance") return event.depositId ? 1 : -1;
  return LEDGER_SIGN[event.kind] ?? 0;
}

/** The guest ledger's credit balance the money rows make (pure). */
export function ledgerOfEvents(events: ReadonlyArray<{ kind: HotelMoneyEventKind; amount: number; depositId?: string | null }>): number {
  return round4(events.reduce((sum, event) => sum + signOf(event) * event.amount, 0));
}

/** An open folio's credit on the guest ledger: what was paid and held less what was billed (pure). */
export function folioCredit(totals: { billed: number; paid: number; deposits: number }): number {
  return round4(totals.paid + totals.deposits - totals.billed);
}

export const isDifference = (value: number) => Math.abs(value) >= 0.005;

export type ReconciliationCheckKey = "roomNights" | "finalBills" | "billedLines" | "ledgerVsEvents" | "eventsVsFolios";

export interface ReconciliationCheck {
  key: ReconciliationCheckKey;
  expected: number;
  actual: number;
  difference: number;
  matches: boolean;
}

export function check(key: ReconciliationCheckKey, expected: number, actual: number): ReconciliationCheck {
  const difference = round4(actual - expected);
  return { key, expected: round4(expected), actual: round4(actual), difference, matches: !isDifference(difference) };
}

/** Each night's posted revenue against what it sold for: the nights that differ (pure). */
export function nightDifferences<T extends { id: string; amount: number }>(sold: readonly T[], posted: ReadonlyMap<string, number>): Array<T & { posted: number; difference: number }> {
  const out: Array<T & { posted: number; difference: number }> = [];
  for (const night of sold) {
    const onFolios = round4(posted.get(night.id) ?? 0);
    const difference = round4(onFolios - night.amount);
    if (isDifference(difference)) out.push({ ...night, posted: onFolios, difference });
  }
  return out;
}
