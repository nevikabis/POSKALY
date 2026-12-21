"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { cn } from "@/lib/utils";
import { countTotal, type CashCountLine } from "@/lib/pos/denominations";

/** The quantities typed in, by note or coin value. */
export type CashCountDraft = Record<string, number>;

/** The draft as a count to send: rows with a quantity, largest first; null when none. */
export function countLinesOf(draft: CashCountDraft): CashCountLine[] | null {
  const lines = Object.entries(draft)
    .map(([value, qty]) => ({ value: Number(value), qty }))
    .filter((line) => line.qty > 0)
    .sort((a, b) => b.value - a.value);
  return lines.length ? lines : null;
}

/**
 * What a figure and its count say together: the count's total, and whether
 * it disagrees with the figure (the till sends both only when they agree;
 * the server checks the same, `checkedCashCount`).
 */
export function cashCountCheck(draft: CashCountDraft, amount: number, currency: string): { lines: CashCountLine[] | null; total: number; mismatch: boolean } {
  const lines = countLinesOf(draft);
  const total = lines ? countTotal(lines, currency) : 0;
  return { lines, total, mismatch: lines !== null && Math.abs(total - amount) >= 0.005 };
}

interface CashCountPanelProps {
  idPrefix: string;
  denominations: number[];
  currency: string;
  draft: CashCountDraft;
  onDraftChange: (next: CashCountDraft) => void;
  /** "Use this total": the figure becomes the count's total. */
  onUseTotal: (total: number) => void;
  fp: (amount: number) => string;
  disabled?: boolean;
  /** Opens unfolded (the close count, where counting is the job). */
  defaultOpen?: boolean;
}

/**
 * Count the drawer note by note (shift audit R2, G1): a quantity for each
 * note and coin, its line total, and the whole, which "Use this total" puts
 * in the figure beside it. Nothing shows when the business has no list for
 * its currency (lib/pos/denominations.ts).
 */
export function CashCountPanel({ idPrefix, denominations, currency, draft, onDraftChange, onUseTotal, fp, disabled, defaultOpen = false }: CashCountPanelProps) {
  const t = useTranslations("pos.cashCount");
  const [open, setOpen] = React.useState(defaultOpen);
  if (denominations.length === 0) return null;
  const lines = countLinesOf(draft);
  const total = lines ? countTotal(lines, currency) : 0;
  const bodyId = `${idPrefix}-count`;

  return (
    <div className="overflow-hidden rounded-xl border bg-muted/30">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2.5 text-sm font-medium transition-colors hover:bg-muted/60"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", !open && "-rotate-90")} />
        {t("toggle")}
        {lines ? <span className="ms-auto font-semibold tabular-nums">{fp(total)}</span> : null}
      </button>
      {open ? (
        <div id={bodyId} className="space-y-3 border-t px-3 pb-3 pt-3">
          {/* Tiles as wide as the panel allows: two across in a dialog, one on a narrow phone. */}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2">
            {denominations.map((value) => {
              const key = String(value);
              const qty = draft[key] ?? 0;
              const inputId = `${idPrefix}-qty-${key.replace(".", "_")}`;
              return (
                <div
                  key={key}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border bg-background py-1.5 ps-2.5 pe-1.5 transition-colors focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/15",
                    qty > 0 && "border-primary/40 bg-primary/5",
                  )}
                >
                  <div className="min-w-0 flex-1 leading-tight">
                    <label htmlFor={inputId} className="block truncate text-sm font-semibold tabular-nums">
                      {fp(value)}
                    </label>
                    <span className={cn("block truncate text-caption tabular-nums", qty > 0 ? "text-action-ink" : "text-muted-foreground/60")}>
                      {fp(countTotal([{ value, qty }], currency))}
                    </span>
                  </div>
                  <NumberInput
                    id={inputId}
                    aria-label={t("qtyOf", { value: fp(value) })}
                    min={0}
                    step={1}
                    value={qty || undefined}
                    whenEmpty={0}
                    normalize={Math.trunc}
                    disabled={disabled}
                    placeholder="0"
                    inputMode="numeric"
                    onFocus={(event) => event.currentTarget.select()}
                    onValueChange={(next) => onDraftChange({ ...draft, [key]: Math.max(0, Math.trunc(next ?? 0)) })}
                    className="h-9 w-16 shrink-0 rounded-md px-1 text-center text-sm font-semibold tabular-nums [appearance:textfield] placeholder:font-normal placeholder:text-muted-foreground/50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-3 rounded-lg bg-background px-3 py-2 text-sm">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="text-muted-foreground">{t("total")}</span>
              <span className="truncate text-base font-semibold tabular-nums">{fp(total)}</span>
            </div>
            <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 rounded-lg" disabled={disabled || !lines} onClick={() => onUseTotal(total)}>
              {t("useTotal")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
