import type { Density } from "./use-board-prefs";

/**
 * POS-143: the sizes of a ticket card, by the screen's density. Compact (the default) fits a busy board on a tablet and is
 * still read from 2 m; Large is for a screen high on a wall. What is touched keeps 44 px at least in both: an item's row,
 * the main action and the buttons beside it. Whole class names, so Tailwind sees each one.
 */
export const TICKET_TYPE: Readonly<Record<Density, Readonly<Record<"card" | "label" | "number" | "age" | "meta" | "row" | "qty" | "item" | "modifier" | "note" | "mark" | "action" | "icon", string>>>> = {
  compact: {
    card: "gap-1.5 p-2",
    label: "text-figure-m",
    number: "text-title-3",
    age: "h-7 gap-1 text-title-2",
    meta: "text-small",
    row: "min-h-11 gap-1.5 py-0.5",
    qty: "min-w-5 text-title-2 leading-snug",
    item: "text-title-2 leading-snug",
    modifier: "text-small",
    note: "text-body",
    mark: "size-5",
    action: "h-11 text-title-3",
    icon: "size-11",
  },
  large: {
    card: "gap-2 p-3",
    label: "text-figure-l",
    number: "text-title-2",
    age: "h-9 gap-1.5 text-figure-m",
    meta: "text-body",
    row: "min-h-14 gap-3 py-2",
    qty: "min-w-7 text-figure-m min-[1680px]:text-title-1",
    item: "text-figure-m min-[1680px]:text-title-1",
    modifier: "text-title-3 min-[1680px]:text-title-2",
    note: "text-title-3 min-[1680px]:text-title-2",
    mark: "size-7",
    action: "h-14 text-title-2",
    icon: "size-14",
  },
};
