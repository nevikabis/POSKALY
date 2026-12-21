"use client";

import type { ReactNode } from "react";
import { Plus } from "@/components/icons/i/plus";
import { Banknote } from "@/components/icons/i/banknote";
import { Bike } from "@/components/icons/i/bike";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { UtensilsCrossed } from "@/components/icons/i/utensils-crossed";
import { useTranslations } from "next-intl";
import { ListRow } from "@/components/common/list-row";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { minutesOpen, openFor, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import { openIntentOf, type OpenTabTarget, type TabIntent } from "@/lib/pos/restaurant/table-actions";
import { cn } from "@/lib/utils";

const CARD = "overflow-hidden rounded-panel bg-card shadow-card";
/** The one tile of the side column: an icon over a word of at most two lines, 64 high (the panel's quick actions and New order wear it as kit `secondary`; D-23). */
export const ACTION_TILE = "h-16 min-w-0 touch-manipulation flex-col justify-center gap-1 whitespace-normal rounded-2xl px-1 text-caption font-semibold has-[>svg]:px-1 [&_svg]:size-5";

/**
 * D4.8: "New order": Dine-in and Pickup (an order at no table). Each opens what the old buttons opened (`data-walk-in`).
 * TABLES-VIEW-2 §4.5: from 1280 a card under the chosen table's panel with its title and the tiles in one row, 64 high, the
 * icon over a label of at most two lines, all kit `secondary` like the panel's quick actions while a table is chosen (the
 * panel's lime button is then the column's one action); with no table chosen Dine-in, the usual order, is the column's one
 * action and is `strong`. On a short screen the caller swaps it for `NewOrderButton`. Delivery and Pickup for later are v1.2.
 */
/** rst-t4 (posmic CG-35): the till's delivery order and the riders' hand-in, offered when the till passes them. */
export interface DeliveryActions {
  onDelivery?: () => void;
  onHandIn?: () => void;
}

export function NewOrderTiles({ onStartOrder, tableChosen = false, className, onDelivery, onHandIn }: { onStartOrder: (target: OpenTabTarget) => void; tableChosen?: boolean; className?: string } & DeliveryActions) {
  const t = useTranslations("restaurant.till.rt");
  const tile = (key: string, icon: ReactNode, word: string, onClick: () => void, strong = false) => (
    <Button key={key} type="button" variant={strong && !tableChosen ? "strong" : "secondary"} size="lg" onClick={onClick} className={ACTION_TILE} data-walk-in={key}>
      {icon}
      <span className="line-clamp-2 min-w-0 text-center leading-tight">{word}</span>
    </Button>
  );
  return (
    <section className={cn(CARD, "p-4", className)} aria-labelledby="rt-new-order-title" data-rt-new-order="">
      <h2 id="rt-new-order-title" className="mb-3 text-title-3 text-foreground">
        {t("newOrder.title")}
      </h2>
      <div className="grid grid-cols-2 gap-2">
        {tile("dine_in", <UtensilsCrossed />, t("newOrder.dineIn"), () => onStartOrder({ kind: "dine_in" }), true)}
        {tile("pickup", <ShoppingBag />, t("newOrder.pickup"), () => onStartOrder({ kind: "pickup" }))}
        {onDelivery ? tile("delivery", <Bike />, t("newOrder.delivery"), onDelivery) : null}
        {onHandIn ? tile("hand_in", <Banknote />, t("newOrder.handIn"), onHandIn) : null}
      </div>
    </section>
  );
}

/**
 * TABLES-VIEW-2 §2, §4.5: "New order" as one button that opens a menu (above it, to its end): Dine-in and Pickup, rows 48
 * high. `floating`: the round button over the canvas's bottom right (under 1280); not: a 48-high secondary button in the
 * side column on a short screen. The same `data-walk-in` hooks.
 */
export function NewOrderButton({ onStartOrder, floating = false, className, onDelivery, onHandIn }: { onStartOrder: (target: OpenTabTarget) => void; floating?: boolean; className?: string } & DeliveryActions) {
  const t = useTranslations("restaurant.till.rt");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="secondary" size="lg" className={cn(floating ? "h-12 rounded-full px-5 shadow-e2" : "h-12 w-full rounded-2xl", className)} data-rt-new-order-button="">
          <Plus />
          {t("newOrder.title")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="min-w-56">
        <DropdownMenuItem className="h-12" onSelect={() => onStartOrder({ kind: "dine_in" })} data-walk-in="dine_in">
          <UtensilsCrossed />
          {t("newOrder.dineIn")}
        </DropdownMenuItem>
        <DropdownMenuItem className="h-12" onSelect={() => onStartOrder({ kind: "pickup" })} data-walk-in="pickup">
          <ShoppingBag />
          {t("newOrder.pickup")}
        </DropdownMenuItem>
        {onDelivery ? (
          <DropdownMenuItem className="h-12" onSelect={onDelivery} data-walk-in="delivery">
            <Bike />
            {t("newOrder.delivery")}
          </DropdownMenuItem>
        ) : null}
        {onHandIn ? (
          <DropdownMenuItem className="h-12" onSelect={onHandIn} data-walk-in="hand_in">
            <Banknote />
            {t("newOrder.handIn")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The rows of the open tabs at no table, one tap opens the tab: the till header's "No table" panel reads them ("Dine-in · 11h
 * 25m · 4 not sent", the total, a chevron). Oldest first, as `walkInTabs` gives them.
 */
export function WithoutTableRows({ tabs, now, formatPrice, onOpenTab, className }: { tabs: readonly TabSummary[]; now: number; formatPrice: (amount: number) => string; onOpenTab: (tabId: string, intent: TabIntent) => void; className?: string }) {
  const tTill = useTranslations("restaurant.till");
  return (
    <ul className={cn("divide-y divide-border", className)}>
      {tabs.map((tab) => (
        <li key={tab.id}>
          <ListRow
            icon={tab.kind === "pickup" ? <ShoppingBag /> : <UtensilsCrossed />}
            title={tab.label}
            description={
              <>
                {`${tTill(`kinds.${tab.kind}`)} · `}
                {openFor(minutesOpen(tab.openedAt, now))}
                {tab.kitchen.readyLines > 0 ? ` · ${tTill("readyCount", { count: tab.kitchen.readyLines })}` : ""}
                {tab.kitchenUnsentCount > 0 ? ` · ${tTill("unsent", { count: tab.kitchenUnsentCount })}` : ""}
                {tab.kitchenHeldCount > 0 ? ` · ${tTill("held", { count: tab.kitchenHeldCount })}` : ""}
              </>
            }
            trailing={<span className="text-body font-semibold tabular-nums text-foreground">{formatPrice(Number(tab.subtotal))}</span>}
            render={(row) => <Button type="button" variant={null} size={null} {...row} className={cn(row.className, "justify-start whitespace-normal font-normal")} onClick={() => onOpenTab(tab.id, openIntentOf(tab))} data-walk-in-tab={tab.label} />}
          />
        </li>
      ))}
    </ul>
  );
}
