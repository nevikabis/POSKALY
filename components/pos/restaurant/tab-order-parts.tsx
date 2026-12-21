"use client";

import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Minus } from "@/components/icons/i/minus";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ProductPicture } from "@/components/pos/till/product-picture";
import { minutesSeated, type LineStage, type RemovableState, type TabOrderPhase, type TillMode, type TillTab } from "@/lib/pos/restaurant/tab-order";
import { openFor, tableStateOf, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import type { POSCartItem } from "@/lib/pos/pos-types";
import { TABLE_STATE_CLASSES } from "@/lib/status-registry";
import { cn } from "@/lib/utils";

/**
 * W5-T1: the restaurant's parts of the till's one top row and its cart (ui-spec 2.2, 4.4; COUNTER-2 §5): the Tables | Counter
 * switch, the open order's title, the "already ordered" row over this round's items, and an ordered line as the review
 * shows it (a tab's lines change through the server; an item can be taken off, RC-2).
 */

/**
 * The Tables | Counter switch, first in the top row in both modes so it never moves (D-56). A mode, not a state: the chosen
 * option is the ink fill, never the brand. Offline the Tables option is off and says why (S4); on a phone the reason is a
 * caption under it, since a title is not seen on a touch screen.
 */
export function TillModeSwitch({ mode, onMode, tablesOff }: { mode: TillMode; onMode: (mode: TillMode) => void; tablesOff: string | null }) {
  const t = useTranslations("restaurant.till.modes");
  return (
    <div className="flex shrink-0 flex-col items-start gap-1">
      <div role="tablist" aria-label={t("label")} className="inline-flex h-10 shrink-0 items-center gap-1 rounded-full bg-muted p-1" data-till-modes="">
        {(["tables", "counter"] as const).map((option) => {
          const chosen = option === mode;
          const off = option === "tables" && tablesOff !== null;
          return (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={chosen}
              aria-disabled={off || undefined}
              title={off ? (tablesOff ?? undefined) : undefined}
              onClick={() => (off || chosen ? undefined : onMode(option))}
              className={cn(
                "inline-flex h-full min-w-11 touch-manipulation items-center justify-center rounded-full px-4 text-small font-semibold outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft",
                chosen ? "bg-foreground text-background" : "text-ink-2 hover:text-foreground",
                off && "cursor-not-allowed text-disabled hover:text-disabled",
              )}
              data-till-mode={option}
            >
              {t(option)}
            </button>
          );
        })}
      </div>
      {tablesOff ? (
        <span className="text-caption text-ink-2 lg:hidden" data-till-tables-off="">
          {tablesOff}
        </span>
      ) : null}
    </div>
  );
}

/** The table's state as its tiles say it, from the order as last read. */
function stateOf(tab: TillTab) {
  return tableStateOf([{ ...tab, lineCount: tab.lines.filter((line) => line.status !== "void").length } as unknown as TabSummary]);
}

/**
 * The open order in the top row (COUNTER-2 §5): Back to the floor (Esc), "Add items · T4" or "Review order · T4", the table's
 * state pill in its own palette, and "Seated 12 min · 2 guests".
 */
export function TabOrderTitle({ tab, phase, now, onBack }: { tab: TillTab; phase: TabOrderPhase; now: number; onBack: () => void }) {
  const t = useTranslations("restaurant.till.order");
  const tTill = useTranslations("restaurant.till");
  const state = stateOf(tab);
  const classes = TABLE_STATE_CLASSES[state];
  const minutes = minutesSeated(tab.openedAt, now);
  const seated = tab.guests ? t("seatedWithGuests", { time: openFor(minutes), guests: tab.guests }) : t("seated", { time: openFor(minutes) });
  return (
    <div className="flex min-w-0 shrink items-center gap-2" data-tab-order={tab.id}>
      <Button type="button" variant="secondary" size="icon-lg" className="size-10 shrink-0 rounded-full" onClick={onBack} aria-label={t("back")} title={t("back")} aria-keyshortcuts="Escape" data-tab-order-back="">
        <ArrowLeft className="rtl:rotate-180" />
      </Button>
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-2">
          <span className="truncate text-body font-semibold" title={tab.label}>
            {phase === "add" ? t("addItems", { label: tab.label }) : t("review", { label: tab.label })}
          </span>
          <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-caption font-semibold", classes.fill, classes.ink)} data-tab-order-state={state}>
            {tTill(`states.${state}`)}
          </span>
        </p>
        <p className="truncate text-caption text-ink-2">{seated}</p>
      </div>
    </div>
  );
}

/** Over this round's items: what the order already holds, a tap away from its review. */
export function OrderedRow({ count, total, onReview }: { count: number; total: string; onReview: () => void }) {
  const t = useTranslations("restaurant.till.order");
  if (count <= 0) return null;
  return (
    <button
      type="button"
      onClick={onReview}
      className="flex min-h-12 w-full shrink-0 items-center gap-2 border-t border-border bg-subtle px-4 text-start text-body text-ink-2 transition-colors hover:text-foreground"
      data-tab-ordered=""
    >
      <span className="min-w-0 flex-1 truncate">{t("alreadyOrdered", { count })}</span>
      <span className="shrink-0 font-semibold tabular-nums text-foreground">{total}</span>
      <ChevronRight aria-hidden className="size-4 shrink-0 rtl:rotate-180" />
    </button>
  );
}

/** What a review row offers to take it off the order (RC-2): where the item stands, and what the buttons do. */
export interface TabLineRemoval {
  /** Not yet sent, or with the kitchen (said on the row; the removal then takes a reason and the right to void). */
  state: RemovableState;
  /** A write to the order is running, or the till is offline: the buttons wait. */
  disabled: boolean;
  /** Takes the whole line off. */
  onRemove: () => void;
  /** Takes one off; only for a line of more than one. */
  onOneLess?: () => void;
}

/**
 * One ordered line in the review: its picture, name, "2 × 450" and options, and its amount. Its quantity and note change
 * through the server, not here; only taking it off (all of it, or one) is offered, when `removal` is given.
 */
export function TabBillLineRow({ item, amount, each, removal, stage }: { item: POSCartItem; amount: string; each: string | null; removal?: TabLineRemoval; stage?: LineStage | null }) {
  const t = useTranslations("restaurant.till.order.remove");
  const tPick = useTranslations("restaurant.till.pick");
  const caption = [stage ? tPick(stage) : removal?.state === "sent" ? tPick("inKitchen") : null, item.variantName, each, item.lineNote ? `“${item.lineNote}”` : null].filter(Boolean).join(" · ");
  return (
    <div role="listitem" className="flex flex-col border-b border-border bg-popover px-4 py-2 last:border-b-0" data-tab-bill-line={item.id} data-tab-line-state={removal?.state}>
      <div className="flex min-h-12 items-center gap-3">
        <span className="block size-10 shrink-0 overflow-hidden rounded-tile">
          <ProductPicture src={item.image} name={item.name} pixels={80} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-body font-semibold" title={item.name}>
            {item.name}
          </p>
          {caption ? (
            <p className="truncate text-caption text-ink-2" title={caption}>
              {caption}
            </p>
          ) : null}
        </div>
        <span className="shrink-0 text-body font-semibold tabular-nums">{amount}</span>
      </div>
      {removal ? (
        <div className="flex items-center justify-end gap-2 pt-1">
          {removal.onOneLess ? (
            <Button type="button" variant="secondary" size="icon-lg" className="size-11" disabled={removal.disabled} onClick={removal.onOneLess} aria-label={t("one", { name: item.name })} title={t("one", { name: item.name })} data-tab-line-less="">
              <Minus aria-hidden className="size-4" />
            </Button>
          ) : null}
          <Button type="button" variant="destructive-quiet" size="lg" className="px-4 text-small" disabled={removal.disabled} onClick={removal.onRemove} aria-label={t("line", { name: item.name })} data-tab-line-remove="">
            {t("action")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
