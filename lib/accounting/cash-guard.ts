import "server-only";

import { eq } from "drizzle-orm";
import { AuthorizationError, ConflictError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { quantizeToCurrency } from "@/lib/intl/money";
import { accountBalance, ALL_BRANCHES } from "@/lib/accounting/trial-balance";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts } from "@/lib/pg/schema";
import { idOf } from "@/lib/accounting/books-db";

/**
 * Cash paid out beyond what the books say a cash account holds (the money
 * audit's G2, owner 2026-10-17). A drawer or a safe cannot hold less than
 * nothing: the Books check already calls such a balance impossible
 * (reliability.ts `impossibleBalances`); this refuses it where it starts —
 * an expense paid, a bill marked paid, a transfer out.
 *
 * - Only accounts of subtype `cash`: a bank may be overdrawn, and the till's
 *   cash in transit follows its drawer counts.
 * - The balance is the account's own, every branch and every day posted so
 *   far. A journal still on its way (posting runs after the response) or
 *   waiting in recovery is not in it, so a refusal can be wrong for a moment:
 *   someone who keeps the books (`accounting.journal`) may record it anyway
 *   (`allowOverdraw`), and the write's audit says by how much.
 * - A soft check: two payments at the same moment may both pass it; the
 *   Books check still reports the balance below zero.
 * - Corrections are never refused (a reversal, a payment undone). A
 *   repeating expense's copy paid automatically (`autoPay`, Money review
 *   gap 2) is checked like any payment, with nobody to record it anyway:
 *   when the cash is short the copy is made unpaid instead
 *   (lib/expenses/recurring-expenses.ts), never refused.
 */

/** Who may take a cash account below zero when the books say it is short. */
export const OVERDRAW_PERMISSION = "accounting.journal";

export interface CashShortDetails {
  account: { id: string; code: string; name: string; systemKey: SystemAccountKey | null };
  /** What the books say it holds now. */
  balance: number;
  /** What this write would take out of it. */
  amount: number;
  currency: string;
  /** Whether the person asking may record it anyway (`allowOverdraw`). */
  canOverride: boolean;
}

/** A payment the cash cannot cover: 409 `CASH_SHORT`, its figures in `details.cashShort` for the screen to word. */
export class CashShortError extends ConflictError {
  constructor(readonly short: CashShortDetails) {
    super(
      `Account ${short.account.code} ${short.account.name} holds ${short.balance} ${short.currency}: paying ${short.amount} out of it takes it below zero`,
      { cashShort: short },
    );
    this.code = "CASH_SHORT";
  }
}

type CashAccount = { _id: unknown; code: string; name: string; subtype: string; systemKey?: string | null };

/** An account as given: the account itself, or its id. */
const isAccount = (value: unknown): value is CashAccount => typeof value === "object" && value !== null && "subtype" in value;

/**
 * Checks that a cash account covers `amount` paid out of it. Returns null when
 * it does (or the account is no cash account), `{ overdrawn }` when the person
 * recorded it anyway; throws `CashShortError` otherwise (403 when they asked
 * to record it anyway without the right to).
 */
export async function checkCashCovers(
  account: CashAccount | string | { toString(): string },
  amount: number,
  options: { permissions: readonly string[]; currency: string; allowOverdraw?: boolean },
): Promise<{ overdrawn: number } | null> {
  const value = quantizeToCurrency(Number(amount), options.currency);
  if (!(value > 0)) return null;
  const found: CashAccount | null = isAccount(account) ? account : await accountById(String(account));
  if (!found || found.subtype !== "cash") return null;
  const balance = await accountBalance(ALL_BRANCHES, { accountId: idOf(found._id) });
  const after = quantizeToCurrency(balance - value, options.currency);
  if (after >= 0) return null;
  const canOverride = hasPermission(options.permissions, OVERDRAW_PERMISSION);
  if (!options.allowOverdraw) {
    throw new CashShortError({
      account: { id: idOf(found._id), code: found.code, name: found.name, systemKey: (found.systemKey as SystemAccountKey | null | undefined) ?? null },
      balance,
      amount: value,
      currency: options.currency,
      canOverride,
    });
  }
  if (!canOverride) throw new AuthorizationError("Only someone who keeps the books may take a cash account below zero");
  return { overdrawn: -after };
}

async function accountById(id: string): Promise<CashAccount | null> {
  if (!isValidId(id)) return null;
  const [row] = await getDb()
    .select({ _id: ledgerAccounts._id, code: ledgerAccounts.code, name: ledgerAccounts.name, subtype: ledgerAccounts.subtype, systemKey: ledgerAccounts.systemKey })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts._id, idOf(id)))
    .limit(1);
  return row ?? null;
}
