import { floorSummary } from "@/lib/restaurant/tables-board";
import { minutesOpen, type RestaurantFloor, type TabSummary } from "./tables-model";

/**
 * RT (A2, R15): the floor's summary strip: tables taken, open bills with their total, what is not sent to the kitchen yet,
 * and who has waited longest. Counts come from the back office board's `floorSummary` (one rule for both). Pure.
 */

export interface FloorStats {
  /** Tables with an open tab. */
  occupied: number;
  /** All the tables of the floors. */
  tables: number;
  /** Open tabs, of every kind. */
  openBills: number;
  /** What the open bills come to, to four places. */
  openTotal: number;
  /** Open tabs with items for the kitchen not sent: their table names (or labels at no table). */
  notSent: { count: number; tables: string[] };
  /** R15: the oldest wait: food ready at the pass the longest; null when nothing waits. */
  waitingLongest: { label: string; tableId: string | null; tabId: string | null; since: string; minutes: number } | null;
}

/** The floor's figures. `now` is epoch milliseconds. */
export function floorStats(input: { floors: readonly RestaurantFloor[]; tabs: readonly TabSummary[]; now: number }): FloorStats {
  const { floors, tabs, now } = input;
  const summary = floorSummary(floors, tabs);
  const open = tabs.filter((tab) => tab.status === "open");
  const notSent = open.filter((tab) => tab.kitchenUnsentCount > 0).map((tab) => tab.tableName ?? tab.label);

  const waiting = open
    .filter((tab) => tab.kitchen.readyLines > 0)
    .map((tab) => ({ label: tab.tableName ?? tab.label, tableId: tab.tableId, tabId: tab.id, since: tab.kitchen.readySince ?? tab.updatedAt }))
    .filter((entry) => Number.isFinite(Date.parse(entry.since)));
  let longest: (typeof waiting)[number] | null = null;
  for (const entry of waiting) {
    if (!longest || Date.parse(entry.since) < Date.parse(longest.since)) longest = entry;
  }

  return {
    occupied: summary.busy,
    tables: summary.tables,
    openBills: summary.openTabs,
    openTotal: summary.openTotal,
    notSent: { count: notSent.length, tables: notSent },
    waitingLongest: longest ? { ...longest, minutes: minutesOpen(longest.since, now) } : null,
  };
}
