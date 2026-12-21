"use client";

import * as React from "react";
import { DayPicker } from "react-day-picker";
import type { DayProps } from "react-day-picker";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";

import { cn } from "@/lib/utils";

type CalendarProps = React.ComponentProps<typeof DayPicker>;

const RANGE_START_CLASS =
  "rounded-s-full bg-action-soft [&>button]:!bg-action [&>button]:!text-action-foreground [&>button]:hover:!bg-action-hover";
const RANGE_MIDDLE_CLASS =
  "bg-action-soft [&>button]:!bg-transparent [&>button]:!text-action-ink [&>button]:hover:!bg-transparent";
const RANGE_END_CLASS =
  "rounded-e-full bg-action-soft [&>button]:!bg-action [&>button]:!text-action-foreground [&>button]:hover:!bg-action-hover";

function isTrailingOutsideDay(day: DayProps["day"]): boolean {
  if (!day.outside) return false;

  const dateMonth = new Date(day.date.getFullYear(), day.date.getMonth(), 1);
  const displayMonth = new Date(
    day.displayMonth.getFullYear(),
    day.displayMonth.getMonth(),
    1,
  );

  return dateMonth > displayMonth;
}

function withoutRangePaint(className?: string): string | undefined {
  if (!className) return className;

  return [RANGE_START_CLASS, RANGE_MIDDLE_CLASS, RANGE_END_CLASS].reduce(
    (nextClassName, rangeClassName) =>
      nextClassName.replace(rangeClassName, ""),
    className,
  );
}

function CalendarDay({ day, className, ...props }: DayProps) {
  return (
    <td
      className={cn(
        isTrailingOutsideDay(day) ? withoutRangePaint(className) : className,
      )}
      {...props}
    ></td>
  );
}

function Calendar({
  className,
  classNames,
  components,
  showOutsideDays = true,
  captionLayout = "label",
  ...props
}: CalendarProps) {
  // Month and year pickers in the caption, for a date that may be years back —
  // stepping there one arrow click per month is the alternative.
  const dropdowns = captionLayout !== "label";
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      captionLayout={captionLayout}
      className={cn("p-0", className)}
      classNames={{
        root: "w-full",
        months: "flex flex-col gap-8 md:flex-row md:gap-8",
        month: "w-[282px] space-y-4",
        month_caption: "relative flex h-8 items-center justify-center px-10",
        caption_label: dropdowns
          ? "flex h-8 items-center gap-1 rounded-lg ps-2 pe-1 text-body font-medium text-foreground [&>svg]:size-3.5 [&>svg]:text-ink-3"
          : "text-base font-semibold text-foreground",
        dropdowns: "flex items-center justify-center gap-1.5",
        dropdown_root:
          "relative rounded-lg border border-control bg-card shadow-e1 has-focus:border-action has-focus:ring-[3px] has-focus:ring-ring-soft",
        dropdown: "absolute inset-0 cursor-pointer opacity-0",
        nav: "contents",
        button_previous:
          "absolute start-0 top-0 z-10 flex size-8 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40",
        button_next:
          "absolute end-0 top-0 z-10 flex size-8 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40",
        chevron: "size-4",
        month_grid: "w-full border-collapse",
        weekdays: "flex",
        weekday:
          "flex size-10 items-center justify-center text-small font-medium text-ink-3",
        weeks: "flex flex-col gap-1",
        week: "flex",
        day: "relative size-10 p-0 text-center text-body font-medium text-foreground",
        day_button:
          "relative z-10 flex size-10 items-center justify-center rounded-full transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft",
        outside:
          "text-disabled [&>button]:text-disabled",
        disabled:
          "pointer-events-none text-disabled opacity-50 [&>button]:text-disabled",
        selected: "[&>button]:bg-action [&>button]:text-action-foreground [&>button]:hover:bg-action-hover",
        range_start: RANGE_START_CLASS,
        range_middle: RANGE_MIDDLE_CLASS,
        range_end: RANGE_END_CLASS,
        today: "[&>button]:font-semibold [&>button]:ring-1 [&>button]:ring-border-strong",
        ...classNames,
      }}
      components={{
        Day: CalendarDay,
        Chevron: ({ orientation, className: chevronClassName }) =>
          orientation === "left" ? (
            <ChevronLeft className={cn("size-4", chevronClassName)} />
          ) : orientation === "down" ? (
            <ChevronDown className={cn("size-4", chevronClassName)} />
          ) : (
            <ChevronRight className={cn("size-4", chevronClassName)} />
          ),
        ...components,
      }}
      {...props}
    />
  );
}

export { Calendar };
