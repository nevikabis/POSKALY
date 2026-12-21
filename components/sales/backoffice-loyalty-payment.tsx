"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Star } from "@/components/icons/i/star";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import type { TillLoyalty } from "@/components/pos/loyalty/tender-slot";
import { useRedemptionProblemText } from "@/components/pos/loyalty/use-redemption-problem-text";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { checkRedemption, maxRedeemablePoints, valueOfPoints } from "@/lib/loyalty/loyalty-rules";

/**
 * Loyalty points as a payment on the back-office invoice (G17): the till's
 * points panel (components/pos/loyalty/tender-slot.tsx) for a form. The same
 * rules (lib/loyalty/loyalty-rules.ts) turn points into an amount, so the
 * `loyalty` tender the form sends is the one the server books; the server
 * checks again against its own total (lib/loyalty/tender.ts).
 *
 * The share is worked out on what the server will charge (POST
 * /api/sales/quote: tax, a tax-exempt customer, the most cash rounding can
 * take off), not on the form's shelf-price subtotal, so what this offers is
 * what the server takes (review V2). No points while that is being priced.
 */

export interface InvoicePoints {
  points: number;
  /** What the points pay (0 while there is a problem). */
  value: number;
  /** Why these points cannot pay, in words; null when they can. */
  problem: string | null;
}

interface BackofficeLoyaltyPaymentProps {
  customerId: string;
  /** What points may pay a share of: the server's total less gift card lines; null while it is priced. */
  payable: number | null;
  /** What the other payment lines already cover. */
  otherPaid: number;
  currency: string;
  fp: (amount: number) => string;
  /** null = no points on this invoice. */
  onChange: (points: InvoicePoints | null) => void;
}

export function BackofficeLoyaltyPayment({ customerId, payable, otherPaid, currency, fp, onChange }: BackofficeLoyaltyPaymentProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const describe = useRedemptionProblemText(fp);
  const [info, setInfo] = React.useState<TillLoyalty | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [active, setActive] = React.useState(false);
  const [points, setPoints] = React.useState<number | undefined>(undefined);
  const push = React.useEffectEvent((next: InvoicePoints | null) => onChange(next));

  React.useEffect(() => {
    let cancelled = false;
    apiClient
      .get<TillLoyalty>("/api/loyalty/till", { query: { customerId } })
      .then((data) => {
        if (!cancelled) setInfo(data);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(describeApiError(failure, tSafe("loyalty.till.loadFailed", "The customer's points could not be read")));
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, tSafe]);

  const pricing = payable === null;
  const remaining = Math.max(0, (payable ?? 0) - otherPaid);
  const most = info && !pricing ? maxRedeemablePoints({ balance: info.balance, payable: payable ?? 0, remaining, settings: info.rules, currency }) : 0;
  const check =
    info && !pricing
      ? checkRedemption({ points: points ?? 0, balance: info.balance, payable: payable ?? 0, remaining, settings: { ...info.rules, enabled: info.enabled }, currency })
      : null;
  const problem = pricing ? tSafe("sales.new.points.pricing", "Working out the total…") : check?.problem ? describe(check.problem) : null;
  const value = problem ? 0 : (check?.value ?? 0);
  const usable = Boolean(info?.enabled && info.balance > 0);

  React.useEffect(() => {
    push(active && usable ? { points: points ?? 0, value, problem } : null);
  }, [active, usable, points, value, problem]);

  if (error) return <p className="text-small text-status-danger-ink">{error}</p>;
  if (!info || !usable) return null;

  const balance = (
    <span className="flex items-center gap-2 text-small">
      <Star className="h-4 w-4 text-status-warning" />
      {tSafe("loyalty.till.balance", "{points} points", { points: info.balance.toLocaleString() })}
      <span className="text-ink-3 tabular-nums">({fp(info.value)})</span>
      {info.tier ? <span className="rounded-full bg-action-soft px-2 py-0.5 text-micro font-semibold text-action-ink">{info.tier}</span> : null}
    </span>
  );

  if (!active) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-subtle px-3 py-2" data-testid="invoice-points">
        {balance}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={pricing}
          onClick={() => {
            setPoints(most >= info.rules.minRedeemPoints && most > 0 ? most : undefined);
            setActive(true);
          }}
        >
          {tSafe("sales.new.points.use", "Pay with points")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-control border border-border bg-subtle px-3 py-2" data-testid="invoice-points">
      <div className="flex items-center justify-between gap-2">
        {balance}
        <Button type="button" variant="quiet" size="icon" className="h-8 w-8" onClick={() => setActive(false)} aria-label={tSafe("sales.new.points.remove", "Don't pay with points")}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-caption font-medium text-ink-3" htmlFor="invoice-loyalty-points">
          {tSafe("loyalty.till.pointsToSpend", "Points to spend")}
        </label>
        <NumberInput
          id="invoice-loyalty-points"
          value={points}
          onValueChange={(next) => setPoints(next === undefined ? undefined : Math.max(0, Math.floor(next)))}
          min={0}
          inputMode="numeric"
          className="w-32 text-end tabular-nums"
        />
        <Button type="button" variant="secondary" size="sm" disabled={most <= 0} onClick={() => setPoints(most)}>
          {tSafe("loyalty.till.useMost", "Use {points}", { points: most.toLocaleString() })}
        </Button>
        <span className="ms-auto text-small">
          <span className="text-ink-3">{tSafe("loyalty.till.pays", "They pay")}</span>
          <span className="ms-2 font-semibold tabular-nums" data-testid="invoice-points-value">
            {fp(value)}
          </span>
        </span>
      </div>
      {problem ? <p className="text-caption text-status-danger-ink">{problem}</p> : null}
      <p className="text-caption text-ink-3">
        {tSafe("loyalty.till.rules", "1 point = {value}. At least {minimum} points at a time; points pay up to {percent}% of a sale.", {
          value: fp(valueOfPoints(1, info.rules.valuePerPoint, currency) || info.rules.valuePerPoint),
          minimum: info.rules.minRedeemPoints,
          percent: info.rules.maxRedeemPercent,
        })}
      </p>
    </div>
  );
}
