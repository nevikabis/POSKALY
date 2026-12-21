"use client";

import * as React from "react";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import { X } from "@/components/icons/i/x";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { IconButton } from "@/components/ui/icon-button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { fieldClasses } from "@/components/ui/input";

/**
 * A single date, as the rest of the admin picks dates.
 *
 * The value is "YYYY-MM-DD" — a calendar day, not an instant — because that is
 * what a dated record stores and what an API parses. Days are read and written
 * in the viewer's own timezone: an expense entered on the 1st is on the 1st.
 *
 * Native `<input type="date">` was doing this job, and it renders the browser's
 * format rather than the store's ("27/08/2026" to a reader who writes 8/27),
 * with a picker that matches nothing else on the screen.
 *
 * A date that may be left empty (a quote's last day, an expiry) is `clearable`: once a day is picked, a Clear button
 * sits beside the field and calls `onChange("")`. The calendar alone only picks.
 */
export function DateField({
  id,
  value,
  onChange,
  disabled,
  className,
  placeholder,
  /** Days after this cannot be picked — a cost cannot be incurred in the future. */
  disableAfter,
  /** Days before this cannot be picked — a bill cannot be paid before it exists. */
  disableBefore,
  /**
   * Month and year menus in the calendar's caption, reaching back to
   * `startMonth` — for a date that may be years ago.
   */
  yearPicker = false,
  startMonth,
  /** The last month the menus offer; defaults to `disableAfter`, else 20 years on: without one the calendar ends with this year (POS-103). */
  endMonth,
  invalid = false,
  ariaDescribedBy,
  /** The date is optional: a Clear button beside the field empties it (`onChange("")`). */
  clearable = false,
  /** The Clear button's name when "Clear date" is too general ("Clear expiry date"). */
  clearLabel,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  disableAfter?: Date;
  disableBefore?: Date;
  yearPicker?: boolean;
  startMonth?: Date;
  endMonth?: Date;
  invalid?: boolean;
  ariaDescribedBy?: string;
  clearable?: boolean;
  clearLabel?: string;
}) {
  const locale = useLocale();
  const [open, setOpen] = React.useState(false);

  const selected = React.useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
  }, [value]);

  // One house format ("Nov 27, 2026"), the same as every table and heading (back-office plan B9).
  const text = selected
    ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(selected)
    : placeholder || "";

  const showClear = clearable && !disabled && selected !== undefined;

  const field = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={ariaDescribedBy}
          className={cn(
            fieldClasses,
            "h-(--field-h) w-full min-w-40 justify-between rounded-control px-3 font-normal hover:bg-card hover:text-foreground",
            !selected && "text-ink-3 hover:text-ink-3",
            // The Clear button takes its room from the field, not from the row.
            clearable && "shrink",
            className,
          )}
        >
          {text}
          <CalendarDays className="size-4 text-ink-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto rounded-control border-border p-0 shadow-e2">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected}
          disabled={[
            ...(disableAfter ? [{ after: disableAfter }] : []),
            ...(disableBefore ? [{ before: disableBefore }] : []),
          ]}
          captionLayout={yearPicker ? "dropdown" : "label"}
          startMonth={yearPicker ? startMonth : undefined}
          endMonth={yearPicker ? (endMonth ?? disableAfter ?? new Date(new Date().getFullYear() + 20, 11)) : undefined}
          onSelect={(date) => {
            if (!date) return;
            // Formatted from the local parts, never `toISOString()`: that is
            // UTC, and west of Greenwich it hands back the previous day.
            onChange(
              `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
            );
            setOpen(false);
          }}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  );

  if (!clearable) return field;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {field}
      {showClear ? <ClearDate label={clearLabel} onClear={() => onChange("")} /> : null}
    </div>
  );
}

function ClearDate({ label, onClear }: { label?: string; onClear: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <IconButton label={label ?? tSafe("ui.dateField.clear", "Clear date")} size="sm" type="button" onClick={onClear}>
      <X aria-hidden className="size-4" />
    </IconButton>
  );
}
