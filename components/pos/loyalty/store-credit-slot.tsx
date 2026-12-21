"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Wallet } from "@/components/icons/i/wallet";
import { NumberInput } from "@/components/ui/number-input";
import { registerReturnRefundHook } from "@/components/pos/return-slots";
import { registerTenderSlot, type TenderSlotContext } from "@/components/pos/tender-slots";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { TillLoyalty } from "@/components/pos/loyalty/tender-slot";

/**
 * The `store_credit` tender at the till (L1; main-app F4 on M3's lots): the
 * customer's credit and how much of it pays. The server holds and settles it
 * inside the sale; this panel only keeps the amount under what they have.
 * Also the return dialog's hint for a refund to store credit (when it lapses).
 */

function StoreCreditPanel(context: TenderSlotContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { customer, fp, currency, remaining } = context;
  const available = quantizeToCurrency(customer?.storeCredit ?? 0, currency);
  const [amount, setAmount] = React.useState<number | undefined>(() => (context.amount > 0 ? context.amount : undefined));
  const push = React.useEffectEvent((value: number, blocked: string | null) => {
    context.setAmount(value);
    context.setBlocked(blocked);
  });

  React.useEffect(() => {
    const value = quantizeToCurrency(amount ?? 0, currency);
    push(value, value > available + 1e-9 ? tSafe("loyalty.storeCredit.overBalance", "The customer has {amount} of store credit", { amount: fp(available) }) : null);
  }, [amount, available, currency, fp, tSafe]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-3">
        <span className="flex items-center gap-2 text-sm">
          <Wallet className="h-4 w-4 text-action-ink" />
          {tSafe("loyalty.storeCredit.available", "Store credit on the account")}
        </span>
        <span className="text-sm font-semibold tabular-nums">{fp(available)}</span>
      </div>
      <div>
        <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-store-credit-amount">
          {tSafe("loyalty.storeCredit.amount", "Amount from store credit")}
        </label>
        <NumberInput
          id="pos-store-credit-amount"
          value={amount}
          onValueChange={setAmount}
          min={0}
          inputMode="decimal"
          className="h-12 rounded-xl text-base font-semibold tabular-nums"
          placeholder={String(Math.min(available, remaining))}
          autoFocus
        />
      </div>
    </div>
  );
}

registerTenderSlot("store_credit", {
  available: ({ customer, isOffline }) => !isOffline && Boolean(customer) && (customer?.storeCredit ?? 0) > 0,
  maxAmount: ({ customer }) => customer?.storeCredit ?? 0,
  render: (context) => <StoreCreditPanel {...context} />,
});

/** Under the return dialog's "Store credit" choice: where the refund goes and when it lapses. */
function StoreCreditRefundHint({ customerId }: { customerId: string | null }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [days, setDays] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!customerId) return;
    let cancelled = false;
    apiClient
      .get<TillLoyalty>("/api/loyalty/till", { query: { customerId } })
      .then((data) => {
        if (!cancelled) setDays(data.storeCreditExpiryDays);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [customerId]);
  return (
    <p className="text-xs text-muted-foreground">
      {days && days > 0
        ? tSafe("loyalty.storeCredit.refundExpires", "The refund goes onto the customer's store credit and lapses after {days} days.", { days })
        : tSafe("loyalty.storeCredit.refundKeeps", "The refund goes onto the customer's store credit.")}
    </p>
  );
}

function StoreCreditRefundDone({ amount, fp }: { amount: number; fp: (value: number) => string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return <p className="text-sm">{tSafe("loyalty.storeCredit.refunded", "{amount} added to the customer's store credit.", { amount: fp(amount) })}</p>;
}

registerReturnRefundHook({
  method: "store_credit",
  hint: ({ customerId }) => <StoreCreditRefundHint customerId={customerId} />,
  done: ({ saleReturn, fp }) => <StoreCreditRefundDone amount={saleReturn.refund.amount} fp={fp} />,
});
