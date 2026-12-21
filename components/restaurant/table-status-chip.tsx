"use client";

import type { ComponentPropsWithoutRef } from "react";
import { Check } from "@/components/icons/i/check";
import type { LucideIcon } from "@/components/icons/types";
import { Button } from "@/components/ui/button";
import type { TableState } from "@/lib/pos/restaurant/tables-model";
import { TABLE_STATE_CLASSES, statusOf } from "@/lib/status-registry";
import { cn } from "@/lib/utils";

/**
 * TABLES-VIEW-2 §4.1: a table state's filter chip, shared by the till (size `lg`, 48 high) and the back office board (size `sm`,
 * 36): the state's filled colour with its word and count, no dot. States:
 * - count above 0, off: the state's fill and ink, a transparent 2px edge that takes the solid colour on hover;
 * - on: the solid colour with the on-solid ink and a leading check (`aria-pressed`; pressing it again clears it);
 * - count 0 (and not on) or `compact`: icon and count only, the word in `title` and `aria-label`. A zero chip is `aria-disabled`.
 * A caller's `aria-label` must start with the words the chip shows ("Not sent yet 1 table" for "Not sent yet 1"; WCAG 2.5.3, axe
 * label-content-name-mismatch): a space sits in the text between the word and the count (a flex gap draws the gap, so the space is not seen),
 * so the shown words read "Not sent yet 1", not "Not sent yet1". `state="all"` is the neutral chip: the card's colours off, the foreground colours on. Focus is a solid ring that reaches 3:1
 * on every fill (D-14). The word is passed in, already translated; the caller wires `onClick`.
 */
export type TableChipState = TableState | "all";

export function TableStatusChip({
  state,
  word,
  count,
  on = false,
  compact = false,
  wordWhenEmpty = false,
  icon,
  size = "lg",
  className,
  ...rest
}: {
  state: TableChipState;
  word: string;
  /** Absent: no count (the All chip, which has none). */
  count?: number;
  on?: boolean;
  compact?: boolean;
  /** A chip at 0 keeps its word (muted) instead of shrinking to an icon: the back office board names every state (W5, P-D-4). */
  wordWhenEmpty?: boolean;
  /** D-820: another map's icon for this colour (a hotel room's state), drawn beside the word too. */
  icon?: LucideIcon;
  size?: "lg" | "sm";
  className?: string;
} & Omit<ComponentPropsWithoutRef<typeof Button>, "variant" | "size" | "children">) {
  const empty = count === 0 && !on;
  const small = compact || (empty && !wordWhenEmpty);
  const classes = state === "all" ? null : TABLE_STATE_CLASSES[state];
  const Icon = icon ?? (state === "all" ? null : statusOf("table", state).icon);
  const tone = on
    ? classes
      ? cn(classes.solid, "border-2 border-transparent text-table-on-solid")
      : "border-2 border-transparent bg-foreground text-background"
    : empty
      ? "border border-border bg-card text-ink-2"
      : classes
        ? cn(classes.fill, classes.ink, "border-2 border-transparent", classes.hoverEdge)
        : "border-2 border-border bg-card text-foreground hover:bg-subtle";
  const label = count === undefined ? word : `${word} ${count}`;
  return (
    <Button
      type="button"
      variant={null}
      size={null}
      aria-pressed={on}
      aria-disabled={empty || undefined}
      aria-label={small ? label : undefined}
      title={small ? word : undefined}
      {...rest}
      onClick={empty ? undefined : rest.onClick}
      className={cn(
        "shrink-0 touch-manipulation justify-center whitespace-nowrap rounded-full font-semibold outline-none transition-colors duration-(--motion-fast) ease-standard motion-reduce:transition-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        size === "lg" ? "h-12 gap-2 text-body" : "h-9 gap-1.5 text-small",
        small ? (size === "lg" ? "px-3" : "px-2.5") : size === "lg" ? "px-4" : "px-3",
        tone,
        empty ? "cursor-default" : "",
        className,
      )}
      data-chip-state={state}
    >
      {on ? <Check aria-hidden className="size-4 shrink-0" /> : (small || icon) && Icon ? <Icon aria-hidden className={cn("size-4 shrink-0", empty && classes ? classes.icon : "")} /> : null}
      {small ? null : <span>{word}</span>}
      {count === undefined ? null : (
        <>
          {small ? null : " "}
          <span className="font-bold tabular-nums" data-legend-count={state}>
            {count}
          </span>
        </>
      )}
    </Button>
  );
}
