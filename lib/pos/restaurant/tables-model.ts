import type { FloorPlan as FloorPlanView, RestaurantFloor as RestaurantFloorView, RestaurantTable as RestaurantTableView, TabSummaryView } from "@/lib/restaurant/restaurant-view";

/**
 * RST6 (D-335): the till's floor, as the restaurant's routes answer it (RST1's floor plan, RST3's open tabs):
 * which tab sits at which table, what a table's tile says, and the tabs without a table (eaten in, taken away).
 * Type-only imports: nothing of the services' server code reaches the browser. Pure.
 */

export type FloorPlan = FloorPlanView;
export type RestaurantFloor = RestaurantFloorView;
export type RestaurantTable = RestaurantTableView;

/** A tab on the floor as `GET /api/restaurant/tabs` sends it (instants as ISO text). */
export type TabSummary = TabSummaryView;

/**
 * What a table's tile shows:
 * - `free`: no open tab;
 * - `seated`: a tab with nothing taken yet;
 * - `ordering`: items for the kitchen not yet sent (RST9, D-375: `kitchenUnsentCount`, so an item no station takes
 *   does not keep the table amber);
 * - `served`: everything taken went to the kitchen;
 * - `clearing`: no open tab, and the table waits to be cleared (RST16, D-372: Settings → Restaurant's `clearTables`);
 * - `ready` (RST11, RG-04, D-374): food ready at the pass for it (a line of a tab whose items are all ready): before
 *   every other state, so the food goes out hot.
 *
 * An item held to send later (RST11, RG-10) does not make a table `ordering`: the tile carries its own mark
 * (`heldCountOf`).
 */
export type TableState = "free" | "seated" | "ordering" | "served" | "clearing" | "ready";

/** The open tabs by the table they sit at, oldest first; a table can hold more than one after a split. */
export function tabsByTable(tabs: readonly TabSummary[]): Map<string, TabSummary[]> {
  const byTable = new Map<string, TabSummary[]>();
  for (const tab of tabs) {
    if (tab.status !== "open" || !tab.tableId) continue;
    byTable.set(tab.tableId, [...(byTable.get(tab.tableId) ?? []), tab]);
  }
  for (const list of byTable.values()) list.sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  return byTable;
}

/** RST12B (RG-06, D-350): the floor's "my tables": the tabs a waiter serves. */
export function tabsServedBy(tabs: readonly TabSummary[], serverId: string): TabSummary[] {
  return tabs.filter((tab) => tab.serverId === serverId);
}

/** RST12B (RG-06, D-350): a table another waiter serves: it has open tabs and none of them is the waiter's. */
export function servedByOthers(tableTabs: readonly TabSummary[] | undefined, serverId: string): boolean {
  return Boolean(tableTabs && tableTabs.length > 0 && tableTabs.every((tab) => tab.serverId !== serverId));
}

/** The open tabs at no table: eaten in without one, or taken away; oldest first. */
export function walkInTabs(tabs: readonly TabSummary[]): TabSummary[] {
  return tabs.filter((tab) => tab.status === "open" && !tab.tableId).sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

/** A table's state from its open tabs: the busiest of them; with none, waiting to be cleared when it is marked so. */
export function tableStateOf(tabs: readonly TabSummary[] | undefined, table?: Pick<RestaurantTable, "needsClearingSince"> | null): TableState {
  if (!tabs || tabs.length === 0) return table?.needsClearingSince ? "clearing" : "free";
  if (tabs.some((tab) => tab.kitchen.readyLines > 0)) return "ready";
  if (tabs.some((tab) => tab.kitchenUnsentCount > 0)) return "ordering";
  if (tabs.some((tab) => tab.lineCount > 0)) return "served";
  return "seated";
}

/** CG-TB (D-464): the waiters serving a table's tabs, by name, each once, oldest tab first ("" with none named). */
export function tabWaiters(tabs: readonly TabSummary[] | undefined): string {
  return [...new Set((tabs ?? []).map((tab) => tab.serverName?.trim()).filter((name): name is string => Boolean(name)))].join(", ");
}

/** RST11 (RG-10, D-374): items held to send later at a table's tabs ("send later": the tile's own mark, not amber). */
export function heldCountOf(tabs: readonly TabSummary[] | undefined): number {
  return (tabs ?? []).reduce((sum, tab) => sum + tab.kitchenHeldCount, 0);
}

/** The floor's tables the till offers: switched-on tables of switched-on floors. */
export function servingFloors(plan: FloorPlan | null): RestaurantFloor[] {
  if (!plan) return [];
  return plan.floors.filter((floor) => floor.isActive).map((floor) => ({ ...floor, tables: floor.tables.filter((table) => table.isActive) }));
}

/** Whole minutes since `openedAt` (an instant), never below 0. */
export function minutesOpen(openedAt: string, now: number): number {
  const opened = Date.parse(openedAt);
  if (!Number.isFinite(opened)) return 0;
  return Math.max(0, Math.floor((now - opened) / 60_000));
}

/** How long a tab has been open, compact: "12m", "1h 05m". */
export function openFor(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
