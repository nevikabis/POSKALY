"use client";

import { createPortal } from "react-dom";
import { UtensilsCrossed } from "@/components/icons/i/utensils-crossed";
import { useTranslations } from "next-intl";
import type { TabIntent } from "@/lib/pos/restaurant/table-actions";
import type { TabSummary } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";
import { WithoutTableRows } from "./new-order-tiles";
import { TablesStats, type TablesStatsProps } from "./tables-stats";
import { TopBarList } from "./top-bar-list";

/**
 * What the Tables screen puts in the till's top row (ui-spec 2.2): the tabs at no table ("No table · N", drawn only while
 * there are some) and the floor's figures (the strip, last in the row). Posmic's drawer, waitlist, deliveries and Pay tips
 * tools are not here: the register badge and the toolbar keep the till's own tools, and waitlist, deliveries and tips are v1.2.
 */
export interface TablesBarExtras {
  stats?: TablesStatsProps;
  noTable?: { tabs: readonly TabSummary[]; now: number; formatPrice: (amount: number) => string; onOpenTab: (tabId: string, intent: TabIntent) => void };
}

/**
 * INTERFACES I2: where the extras go. `slot`: the till's one top row (the workspace's), as a portal; none: this draws its own
 * `h-14` bar (a test, a page of its own).
 */
export interface TablesTopBarProps {
  slot?: HTMLElement | null;
}

/** The list chip and the strip, the same in the till's row and in the bar of its own. */
function BarExtras({ noTable, stats }: TablesBarExtras) {
  const t = useTranslations("restaurant.till.rt");
  return (
    <>
      {noTable ? (
        <TopBarList
          icon={<UtensilsCrossed className="h-3.5 w-3.5" />}
          label={t("side.noTable")}
          count={noTable.tabs.length}
          title={t("side.noTable")}
          ariaLabel={t("side.noTableAria", { count: noTable.tabs.length })}
          hook="no-table"
        >
          {(close) => <WithoutTableRows tabs={noTable.tabs} now={noTable.now} formatPrice={noTable.formatPrice} onOpenTab={(tabId, intent) => { close(); noTable.onOpenTab(tabId, intent); }} className="pb-2" />}
        </TopBarList>
      ) : null}
      {stats ? <TablesStats {...stats} /> : null}
    </>
  );
}

export function TablesTopBar({ slot, className, stats, noTable }: TablesTopBarProps & TablesBarExtras & { className?: string }) {
  if (slot) return createPortal(<BarExtras stats={stats} noTable={noTable} />, slot);
  return (
    <div className={cn("sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-popover px-4 md:px-6", className)} data-rt-top-bar="">
      <BarExtras stats={stats} noTable={noTable} />
    </div>
  );
}
