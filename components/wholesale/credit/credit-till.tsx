"use client";

import { useEffect, useState } from "react";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { creditGet, useCreditT, type TillCredit } from "./credit-api";

/**
 * BT W2 Wholesale (D-764; 04-wholesale.md "Credit hold", "Blacklist"): the till's credit warning. Once a customer is chosen
 * (online), a held customer shows why before pay: "Credit is on hold: the oldest due is 120 days overdue" or "Blacklisted
 * for credit: cash only". A credit sale for them is refused by the server (409 `details.creditHold`) unless someone with
 * `customers.credit_hold_override` gives a reason; cash still sells. Nothing is drawn for a customer in good standing or a
 * till offline (an offline replay is never held: the goods left).
 */
const cache = new Map<string, { at: number; value: TillCredit | null }>();
const FRESH_MS = 60_000;

function CreditWarning(context: TillExtensionContext) {
  const t = useCreditT();
  const customerId = context.customer?._id ?? null;
  const [credit, setCredit] = useState<TillCredit | null>(null);
  useEffect(() => {
    if (!customerId || context.isOffline) {
      setCredit(null);
      return;
    }
    const kept = cache.get(customerId);
    if (kept && Date.now() - kept.at < FRESH_MS) {
      setCredit(kept.value);
      return;
    }
    let live = true;
    creditGet<TillCredit>(`/customers/${customerId}`)
      .then((answer) => {
        const value = answer.held ? answer : null;
        cache.set(customerId, { at: Date.now(), value });
        if (live) setCredit(value);
      })
      .catch(() => {
        if (live) setCredit(null);
      });
    return () => {
      live = false;
    };
  }, [customerId, context.isOffline]);
  if (!credit) return null;
  const text =
    credit.kind === "blacklist"
      ? t("wholesale.credit.till.blacklisted", "Blacklisted for credit: cash only. {reason}", { reason: credit.message ?? "" })
      : t("wholesale.credit.till.overdue", "Credit is on hold: the oldest due is {days} days overdue (limit {limit}). Take cash, or a manager lifts the hold with a reason.", { days: credit.daysOverdue, limit: credit.holdDays });
  return (
    <div role="alert" className="max-w-[520px] rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-sm text-destructive" data-testid="till-credit-hold" data-hold-kind={credit.kind ?? ""}>
      {text}
    </div>
  );
}

registerTillExtension({ name: "credit-hold", toolbar: CreditWarning });
