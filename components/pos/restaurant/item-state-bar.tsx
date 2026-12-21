"use client";

import { useTranslations } from "next-intl";
import { STATUS_CLASSES, statusOf, type StatusFamily } from "@/lib/status-registry";
import type { ItemStates } from "@/lib/pos/restaurant/item-states";
import { cn } from "@/lib/utils";

/**
 * The family each item state wears (U5, D2 line states): sent items take the registry's kitchen-ticket colours, the
 * items not sent yet the table's "Not sent yet", and the held ones neutral (the registry has no held state).
 */
const FAMILY: Readonly<Record<keyof ItemStates, StatusFamily>> = {
  notSent: statusOf("table", "ordering").family,
  held: "neutral",
  inKitchen: statusOf("kitchenTicket", "preparing").family,
  ready: statusOf("kitchenTicket", "ready").family,
  served: statusOf("kitchenTicket", "served").family,
};

const WORD: Readonly<Record<keyof ItemStates, string>> = {
  notSent: "progress.notSent",
  held: "progress.held",
  inKitchen: "progress.kitchen",
  ready: "progress.ready",
  served: "progress.served",
};

const ORDER: ReadonlyArray<keyof ItemStates> = ["notSent", "held", "inKitchen", "ready", "served"];

/**
 * RT (R2, D4.15): where a tab's items stand, in one line: a thin meter by quantity (hidden from screen readers: the
 * words carry it), then "2 not sent · 3 in the kitchen · 1 ready · 4 served", each after a dot in its family; zero
 * states are left out. Nothing at all: no bar (the parts of a bill paid in pieces are v1.2).
 * The Review header card and the Add items header mount it.
 * `variant="line"` (TABLES-VIEW-2 §4.5, the Tables panel): the same words on one truncated line, no meter, no dots, the whole text
 * in `title`; the table's colour already says the state, and the panel has no room for a meter.
 */
export function ItemStateBar({
  states,
  variant = "bar",
  className,
}: {
  states: ItemStates;
  variant?: "bar" | "line";
  className?: string;
}) {
  const t = useTranslations("restaurant.till.rt");
  const shown = ORDER.filter((key) => states[key] > 0);
  if (shown.length === 0) return null;

  if (variant === "line") {
    const text = shown.map((key) => t(WORD[key], { count: states[key] })).join(" · ");
    return (
      <p className={cn("truncate text-small tabular-nums", className)} title={text} data-rt-item-states="" data-rt-item-states-variant="line">
        {text}
      </p>
    );
  }

  return (
    <div className={cn("flex flex-col gap-2", className)} data-rt-item-states="">
      {shown.length > 0 ? (
        <>
          <div aria-hidden className="flex h-1.5 w-full gap-0.5">
            {shown.map((key) => (
              <span
                key={key}
                className={cn("h-full min-w-1.5 basis-0 rounded-full transition-[flex-grow,background-color] duration-(--motion-base) ease-standard motion-reduce:transition-none", STATUS_CLASSES[FAMILY[key]].solid)}
                style={{ flexGrow: states[key] }}
              />
            ))}
          </div>
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-ink-2">
            {shown.map((key, index) => (
              <span key={key} className="inline-flex items-center gap-1.5 tabular-nums">
                {index > 0 ? (
                  <span aria-hidden className="text-ink-3">
                    ·
                  </span>
                ) : null}
                <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", STATUS_CLASSES[FAMILY[key]].solid)} />
                {t(WORD[key], { count: states[key] })}
              </span>
            ))}
          </p>
        </>
      ) : null}
    </div>
  );
}
