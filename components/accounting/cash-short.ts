"use client";

import { useCallback } from "react";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { ApiClientError } from "@/lib/api/client";
import type { CashShortDetails } from "@/lib/accounting/cash-guard";

/**
 * A payment the server refused because the cash account it leaves is short
 * in the books (409 `CASH_SHORT`, lib/accounting/cash-guard.ts): its figures,
 * or null for any other failure.
 */
export function cashShortOf(error: unknown): CashShortDetails | null {
  if (!(error instanceof ApiClientError) || error.code !== "CASH_SHORT") return null;
  return (error.details?.cashShort as CashShortDetails | undefined) ?? null;
}

/**
 * The words for a short cash account. Someone who keeps the books is asked
 * whether the money really left (`askAnyway`: true sends the payment again
 * with `allowOverdraw`); anyone else is told why (`message`) and keeps the form.
 */
export function useCashShort() {
  const { tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const { confirm } = useConfirmation();

  const describe = useCallback(
    (short: CashShortDetails) =>
      tSafe("banking.cashShort.body", "The books say {account} holds {balance}. Paying {amount} out of it takes it below zero.", {
        account: `${short.account.code} · ${accountName(short.account)}`,
        balance: money(short.balance),
        amount: money(short.amount),
      }),
    [accountName, money, tSafe],
  );

  const message = useCallback(
    (short: CashShortDetails) =>
      `${describe(short)} ${tSafe("banking.cashShort.askBooks", "Pay it from another account, or ask someone who keeps the books to record it.")}`,
    [describe, tSafe],
  );

  const askAnyway = useCallback(
    (short: CashShortDetails) =>
      confirm({
        type: "warning",
        title: tSafe("banking.cashShort.title", "Not enough cash in the books"),
        description: `${describe(short)} ${tSafe(
          "banking.cashShort.anywayHint",
          "Record it anyway only if the money really left: a sale or a deposit may not be on the books yet.",
        )}`,
        confirmText: tSafe("banking.cashShort.recordAnyway", "Record anyway"),
        cancelText: tSafe("common.cancel", "Cancel"),
      }),
    [confirm, describe, tSafe],
  );

  return { message, askAnyway };
}
