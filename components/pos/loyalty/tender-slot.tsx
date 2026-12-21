"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Star } from "@/components/icons/i/star";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { registerTenderSlot, type TenderSlotContext } from "@/components/pos/tender-slots";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { checkRedemption, maxRedeemablePoints, valueOfPoints } from "@/lib/loyalty/loyalty-rules";
import { useRedemptionProblemText } from "@/components/pos/loyalty/use-redemption-problem-text";

/**
 * The `loyalty` tender's panel in the payment dialog (L1): the customer's
 * points, how many to spend, and what they pay — worked out with the same
 * rules the server checks (lib/loyalty/loyalty-rules.ts), so the amount on
 * the tender is the amount the server books. The server refuses again what
 * no longer holds (another till spent them, the rules changed).
 */

export interface TillLoyalty {
  enabled: boolean;
  balance: number;
  value: number;
  currency: string;
  tier: string | null;
  storeCreditExpiryDays: number;
  rules: { pointsPerUnit: number; valuePerPoint: number; minRedeemPoints: number; maxRedeemPercent: number };
}

function LoyaltyTenderPanel(context: TenderSlotContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { customer, remaining, currency, fp } = context;
  const [info, setInfo] = React.useState<TillLoyalty | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [points, setPoints] = React.useState<number | undefined>(undefined);
  // The dialog hands fresh setters each render: call the latest, only when the points change.
  const push = React.useEffectEvent((amount: number, meta: Record<string, unknown>, blocked: string | null) => {
    context.setAmount(amount);
    context.setMeta(meta);
    context.setBlocked(blocked);
  });
  const mostOf = React.useEffectEvent((data: TillLoyalty) =>
    maxRedeemablePoints({ balance: data.balance, payable: context.remaining, remaining: context.remaining, settings: data.rules, currency }),
  );

  React.useEffect(() => {
    if (!customer) return;
    let cancelled = false;
    setInfo(null);
    setError(null);
    apiClient
      .get<TillLoyalty>("/api/loyalty/till", { query: { customerId: customer._id } })
      .then((data) => {
        if (cancelled) return;
        setInfo(data);
        const most = mostOf(data);
        setPoints(most >= data.rules.minRedeemPoints && most > 0 ? most : undefined);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(describeApiError(failure, tSafe("loyalty.till.loadFailed", "The customer's points could not be read")));
      });
    return () => {
      cancelled = true;
    };
  }, [customer, currency, tSafe]);

  const most = info ? maxRedeemablePoints({ balance: info.balance, payable: remaining, remaining, settings: info.rules, currency }) : 0;
  const check = info
    ? checkRedemption({ points: points ?? 0, balance: info.balance, payable: remaining, remaining, settings: { ...info.rules, enabled: info.enabled }, currency })
    : null;

  const describe = useRedemptionProblemText(fp);

  const value = check?.value ?? 0;
  const problemText = !info ? (error ?? tSafe("loyalty.till.loading", "Reading the customer's points…")) : check?.problem ? describe(check.problem) : null;

  React.useEffect(() => {
    push(problemText ? 0 : value, points && !problemText ? { points } : {}, problemText);
  }, [points, value, problemText]);

  if (!customer) return null;
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!info) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {tSafe("loyalty.till.loading", "Reading the customer's points…")}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-3">
        <span className="flex items-center gap-2 text-sm">
          <Star className="h-4 w-4 text-status-warning" />
          {/* The message is a plural (`{points, plural, …}`): it takes the number, never a formatted string ("1,200" read as NaN). */}
          {tSafe("loyalty.till.balance", "{points} points", { points: Number.isFinite(info.balance) ? info.balance : 0 })}
          {info.tier ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-caption font-semibold text-action-ink">{info.tier}</span> : null}
        </span>
        <span className="text-sm font-semibold tabular-nums">{fp(info.value)}</span>
      </div>
      <div>
        <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-loyalty-points">
          {tSafe("loyalty.till.pointsToSpend", "Points to spend")}
        </label>
        <div className="flex gap-2">
          <NumberInput
            id="pos-loyalty-points"
            value={points}
            onValueChange={(next) => setPoints(next === undefined ? undefined : Math.max(0, Math.floor(next)))}
            min={0}
            inputMode="numeric"
            className="h-12 flex-1 rounded-xl text-base font-semibold tabular-nums"
            autoFocus
          />
          <Button type="button" variant="outline" className="h-12 rounded-xl" disabled={most <= 0} onClick={() => setPoints(most)}>
            {tSafe("loyalty.till.useMost", "Use {points}", { points: most.toLocaleString() })}
          </Button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3">
        <span className="text-small font-medium text-muted-foreground">{tSafe("loyalty.till.pays", "They pay")}</span>
        <span className="text-base font-semibold tabular-nums">{fp(value)}</span>
      </div>
      <p className="text-xs text-muted-foreground">
        {tSafe("loyalty.till.rules", "1 point = {value}. At least {minimum} points at a time; points pay up to {percent}% of a sale.", {
          value: fp(valueOfPoints(1, info.rules.valuePerPoint, currency) || info.rules.valuePerPoint),
          minimum: info.rules.minRedeemPoints,
          percent: info.rules.maxRedeemPercent,
        })}
      </p>
    </div>
  );
}

registerTenderSlot("loyalty", {
  available: ({ customer, isOffline }) => !isOffline && Boolean(customer) && (customer?.loyaltyPoints ?? 0) > 0,
  render: (context) => <LoyaltyTenderPanel {...context} />,
});
