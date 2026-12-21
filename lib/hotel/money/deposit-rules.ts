import type { HotelDepositRow, HotelDepositStatus } from "@/lib/pg/schema";
import { round4 } from "../hotel-access";

/**
 * BT H2 Hotel (D-784): a guest deposit's arithmetic, pure (no database). What is held is what was taken less what paid the folio
 * (`applied`), what was kept for damages (`kept`) and what was refunded. Once nothing is held: `applied` (all of it used or
 * kept), `refunded` (all of it given back), or `settled` (some of each).
 */

type DepositMoney = Pick<HotelDepositRow, "amount" | "appliedAmount" | "keptAmount" | "refundedAmount">;

export const heldOfDeposit = (row: DepositMoney): number => round4(row.amount - row.appliedAmount - row.keptAmount - row.refundedAmount);

export function depositStatusAfter(row: DepositMoney): { status: HotelDepositStatus; settled: boolean } {
  if (heldOfDeposit(row) > 0.00005) return { status: "held", settled: false };
  const used = round4(row.appliedAmount + row.keptAmount);
  if (row.refundedAmount <= 0) return { status: "applied", settled: true };
  if (used <= 0) return { status: "refunded", settled: true };
  return { status: "settled", settled: true };
}
