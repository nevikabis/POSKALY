"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { COMMON_EN, MONEY_EN, useKitWords } from "./kit-words";

/** Its own words alone: the till loads this field first. */
const WORDS = { ...COMMON_EN, ...MONEY_EN };

export interface MoneyCurrency {
  code: string;
  symbol: string;
  flag?: string;
  decimals: number;
}

export interface MoneyRate {
  /** "57.1250": 1 unit of the chosen currency in the base currency. */
  value: string;
  /** "2 Dec". */
  date: string;
  /** Days old when older than the shop's limit. */
  staleDays?: number;
  /** A rate override waiting for approval. */
  overridden?: boolean;
}

/** K12 MoneyIn: an amount in one currency with its base-currency value under it. The page (or server) does the arithmetic. */
export function MoneyIn({
  label,
  currencies,
  currency,
  amount,
  onChange,
  base,
  rate,
  onRateChange,
  onUpdateRates,
  noRate = false,
  rateState = "ready",
  onRetryRate,
  readOnly = false,
  disabled = false,
  error,
  id,
  required = false,
}: {
  label?: string;
  /** The label ends in the red required star. */
  required?: boolean;
  currencies: MoneyCurrency[];
  currency: string;
  /** A decimal string. */
  amount: string;
  onChange: (next: { currency: string; amount: string }) => void;
  /** The base currency and the base value as the page formatted it: "Br 5,712.50". */
  base: { code: string; display: string };
  rate?: MoneyRate;
  /** Present only when the person may change the rate (the page checks the permission). */
  onRateChange?: (rate: string, reason: string) => void;
  onUpdateRates?: () => void;
  /** No rate for today: danger help, amount disabled. */
  noRate?: boolean;
  rateState?: "ready" | "loading" | "error";
  onRetryRate?: () => void;
  readOnly?: boolean;
  disabled?: boolean;
  error?: string;
  id?: string;
}) {
  const k = useKitWords(WORDS);
  const generatedId = React.useId();
  const fieldId = id ?? generatedId;
  const [popover, setPopover] = React.useState(false);
  const [draftRate, setDraftRate] = React.useState(rate?.value ?? "");
  const [reason, setReason] = React.useState("");
  const isBase = currency === base.code;
  const selected = currencies.find((item) => item.code === currency);

  if (readOnly) return <MoneyPair amount={`${selected?.symbol ?? ""}${amount}`.trim()} base={isBase ? undefined : base.display} />;

  return (
    <div data-slot="money-in" className="space-y-1">
      {label ? (
        <label htmlFor={fieldId} data-slot="label" data-required={required ? "" : undefined} className="block text-small font-medium">
          {label}
        </label>
      ) : null}
      <div className={cn("flex h-10 items-stretch overflow-hidden rounded-lg border bg-card", error ? "border-status-danger" : "border-border-strong", disabled && "opacity-60")}>
        <div className="w-24 shrink-0 border-e border-border max-sm:w-[88px]">
          <NativeSelect
            aria-label={k("money.currency")}
            value={currency}
            disabled={disabled}
            className="h-full rounded-none border-0 shadow-none"
            onChange={(event) => onChange({ currency: event.target.value, amount })}
          >
            {currencies.map((item) => (
              <option key={item.code} value={item.code}>
                {item.flag ? `${item.flag} ${item.code}` : item.code}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Input
          id={fieldId}
          inputMode="decimal"
          aria-invalid={error ? true : undefined}
          disabled={disabled || noRate}
          value={amount}
          onChange={(event) => onChange({ currency, amount: event.target.value })}
          className="h-full min-w-0 flex-1 rounded-none border-0 text-end tabular-nums shadow-none max-sm:text-base"
        />
      </div>
      {error ? (
        <p role="alert" className="text-caption text-status-danger-ink">
          {error}
        </p>
      ) : null}

      {!isBase ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-ink-2">
          {rateState === "loading" ? (
            <Skeleton className="h-4 w-40" />
          ) : rateState === "error" ? (
            <span>
              {k("money.rateError")}{" "}
              {onRetryRate ? (
                <Button variant="link" onClick={onRetryRate}>
                  {k("common.retry")}
                </Button>
              ) : null}
            </span>
          ) : noRate ? (
            <span className="text-status-danger-ink">
              {k("money.noRate", { code: currency })}{" "}
              {onUpdateRates ? (
                <Button variant="link" onClick={onUpdateRates}>
                  {k("money.addRate")}
                </Button>
              ) : null}
            </span>
          ) : rate ? (
            <>
              <span>
                {k("money.approx")} <strong className="font-semibold tabular-nums text-ink">{base.display}</strong>{" "}
                {k("money.atRate", { code: currency, rate: rate.value, baseCode: base.code })} · {k("money.rateOf", { date: rate.date })}
              </span>
              {rate.overridden ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-status-warning-line bg-status-warning-soft px-2 py-0.5 text-caption font-medium text-status-warning-ink">
                  <span aria-hidden className="size-2 rounded-full bg-status-warning" />
                  {k("money.overridden")}
                </span>
              ) : null}
              {rate.staleDays ? (
                <span className="text-status-warning-ink">
                  {k("money.stale", { n: rate.staleDays })}{" "}
                  {onUpdateRates ? (
                    <Button variant="link" onClick={onUpdateRates}>
                      {k("money.updateRates")}
                    </Button>
                  ) : null}
                </span>
              ) : null}
              {onRateChange ? (
                <Popover open={popover} onOpenChange={setPopover}>
                  <PopoverTrigger asChild>
                    <Button variant="link">{k("money.changeRate")}</Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-72 space-y-3">
                    <label className="block text-small font-medium">
                      {k("money.rate")}
                      <Input className="mt-1 tabular-nums" inputMode="decimal" value={draftRate} onChange={(event) => setDraftRate(event.target.value)} />
                    </label>
                    <label className="block text-small font-medium">
                      {k("money.reason")}
                      <Input className="mt-1" value={reason} onChange={(event) => setReason(event.target.value)} />
                    </label>
                    <div className="flex justify-end gap-2">
                      <Button variant="secondary" size="sm" onClick={() => setPopover(false)}>
                        {k("common.cancel")}
                      </Button>
                      <Button
                        size="sm"
                        disabled={!draftRate.trim() || !reason.trim()}
                        onClick={() => {
                          onRateChange(draftRate.trim(), reason.trim());
                          setPopover(false);
                          setReason("");
                        }}
                      >
                        {k("money.useRate")}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** K12 MoneyPair: read-only, for tables, documents and totals: the amount with its base value under it, both right-aligned. */
export function MoneyPair({ amount, base, className }: { amount: string; base?: string; className?: string }) {
  return (
    <span data-slot="money-pair" className={cn("inline-flex flex-col items-end text-end", className)}>
      <span className="text-body font-semibold tabular-nums">{amount}</span>
      {base ? <span className="text-caption tabular-nums text-ink-3">{base}</span> : null}
    </span>
  );
}
