"use client";

import { useLocale, useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { batchDatesIssue, expiryProblem, withShelfLifeExpiry } from "@/lib/inventory/batch-number";
import { cn } from "@/lib/utils";

export interface BatchFieldsPatch {
  batchNumber?: string;
  expiryDate?: string;
  manufacturedDate?: string;
}

/**
 * G11: a line's batch (lot) number, the day it was made (MFG) and its expiry
 * day, for an item with Track batches on — on a goods receipt, an order
 * receipt and a stock adjustment. A number or an expiry is enough: a batch
 * known only by its expiry is kept under that day. With the item's shelf
 * life, a made day fills the expiry (an expiry typed by hand stays).
 * Spans its grid row so it sits under the line's own fields.
 */
export function BatchFields({
  idPrefix,
  batchNumber,
  expiryDate,
  manufacturedDate = "",
  shelfLifeDays,
  today,
  receivedOn = "",
  onChange,
  disabled,
  optional = false,
  className,
}: {
  idPrefix: string;
  batchNumber: string;
  expiryDate: string;
  manufacturedDate?: string;
  /** The item's shelf life in days: a made day then fills the expiry. */
  shelfLifeDays?: number;
  /** The latest made day the picker offers (`YYYY-MM-DD`). */
  today?: string;
  /** The receipt's business day. Other stock forms leave this unset. */
  receivedOn?: string;
  onChange: (patch: BatchFieldsPatch) => void;
  disabled?: boolean;
  /** The batch may be left empty (an adjustment: soonest expiry first). */
  optional?: boolean;
  className?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const problem = batchDatesIssue({ expiry: expiryDate, manufactured: manufacturedDate }, today);
  const expired = expiryProblem(expiryDate, receivedOn);
  const expiryFloor = manufacturedDate > receivedOn ? manufacturedDate : receivedOn;
  const changeManufactured = (value: string) => {
    const next = withShelfLifeExpiry({ expiry: expiryDate, manufactured: manufacturedDate }, { manufactured: value }, shelfLifeDays);
    onChange({ manufacturedDate: next.manufactured, ...(next.expiry !== undefined ? { expiryDate: next.expiry } : {}) });
  };
  return (
    <div className={cn("col-span-full grid grid-cols-2 gap-2 sm:max-w-2xl sm:grid-cols-3", className)}>
      <div className="col-span-2 space-y-1 sm:col-span-1">
        <Label className="text-xs text-muted-foreground" htmlFor={`${idPrefix}-batch`}>
          {optional ? tSafe("inventory.batches.numberOptional", "Batch (optional)") : tSafe("inventory.batches.number", "Batch number")}
        </Label>
        <Input
          id={`${idPrefix}-batch`}
          value={batchNumber}
          maxLength={60}
          className="h-9 font-mono uppercase"
          disabled={disabled}
          onChange={(event) => onChange({ batchNumber: event.target.value })}
        />
      </div>
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground" htmlFor={`${idPrefix}-manufactured`}>
          {tSafe("inventory.batches.manufactured", "Manufacture date")}
        </Label>
        <Input
          id={`${idPrefix}-manufactured`}
          type="date"
          value={manufacturedDate}
          max={today}
          className="h-9"
          disabled={disabled}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => changeManufactured(event.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground" htmlFor={`${idPrefix}-expiry`}>
          {tSafe("inventory.batches.expiry", "Expiry date")}
        </Label>
        <Input
          id={`${idPrefix}-expiry`}
          type="date"
          value={expiryDate}
          min={expiryFloor || undefined}
          aria-invalid={expired ? true : undefined}
          className="h-9"
          disabled={disabled}
          onChange={(event) => onChange({ expiryDate: event.target.value })}
        />
      </div>
      {problem ? (
        <p className="col-span-2 text-xs text-destructive sm:col-span-3" role="alert">
          {problem === "future"
            ? tSafe("inventory.batches.manufacturedFuture", "The manufacture date cannot be in the future.")
            : tSafe("inventory.batches.manufacturedAfterExpiry", "The manufacture date is after the expiry date.")}
        </p>
      ) : optional ? null : (
        <p className="col-span-2 text-xs text-muted-foreground sm:col-span-3">
          {shelfLifeDays
            ? tSafe(
                "inventory.batches.orExpiryShelfLife",
                "No number on the pack? The expiry date alone is enough. A manufacture date fills the expiry: {days, plural, one {# day} other {# days}} later.",
                { days: shelfLifeDays },
              )
            : tSafe("inventory.batches.orExpiry", "No number on the pack? The expiry date alone is enough.")}
        </p>
      )}
      {expired ? (
        <p className="col-span-full text-xs text-destructive" role="alert" data-batch-expired="">
          {tSafe("inventory.batches.expiredOnArrival", "This batch expired on {date}, before it was received: an expired batch is not taken into stock.", {
            date: formatCalendarDay(expiryDate, locale),
          })}
        </p>
      ) : null}
    </div>
  );
}
