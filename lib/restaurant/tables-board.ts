import { openTablePath, openTabPath, type TableLink } from "@/lib/pos/pos-deep-link";
import { tableStateOf, tabsByTable, type RestaurantFloor, type TabSummary } from "@/lib/pos/restaurant/tables-model";

/**
 * CG-TB (D-464): Restaurant → Tables, the back office's board of a branch's floor (the till's floor, read as the till
 * reads it): what stands over it, and where each tile leads in the till. Pure and client-safe.
 */

/** The branch at a glance. */
export interface FloorSummary {
  /** The tables the till offers (switched-on tables of switched-on floors). */
  tables: number;
  /** No open tab and not waiting to be cleared. */
  free: number;
  /** At least one open tab. */
  busy: number;
  /** No open tab, waiting to be cleared (Settings → Restaurant's `clearTables`). */
  toClear: number;
  /** The guests of the open tabs eaten in (at a table, or eating in without one): pickups seat nobody. */
  covers: number;
  /** Every open tab of the branch, at a table or not. */
  openTabs: number;
  /** What the open tabs come to (their items not voided, as taken), to four places. */
  openTotal: number;
}

/** The branch's floor in figures, as the board's tiles count it. */
export function floorSummary(floors: readonly RestaurantFloor[], tabs: readonly TabSummary[]): FloorSummary {
  const byTable = tabsByTable(tabs);
  const tables = floors.flatMap((floor) => floor.tables);
  let free = 0;
  let busy = 0;
  let toClear = 0;
  for (const table of tables) {
    const state = tableStateOf(byTable.get(table.id), table);
    if (state === "free") free += 1;
    else if (state === "clearing") toClear += 1;
    else busy += 1;
  }
  const open = tabs.filter((tab) => tab.status === "open");
  const total = open.reduce((sum, tab) => sum + Number(tab.subtotal), 0);
  return {
    tables: tables.length,
    free,
    busy,
    toClear,
    covers: open.filter((tab) => tab.kind !== "pickup").reduce((sum, tab) => sum + (tab.guests ?? 0), 0),
    openTabs: open.length,
    // Money added in floating point, rounded back to four places (the money columns').
    openTotal: Math.round(total * 10_000) / 10_000,
  };
}

/** Where a tile or a tab of the board leads in the till: the tab opened, or the table tapped there. */
export function tillPathOf(link: TableLink): string {
  return link.kind === "tab" ? openTabPath(link.id) : openTablePath(link.id);
}
