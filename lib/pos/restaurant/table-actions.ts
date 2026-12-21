import type { TabSummary, TableState } from "./tables-model";

/**
 * RT (D-541): what a table does when tapped, and what its panel offers first (STRATEGY §5's table). One rule for the grid,
 * the list and the floor plan. Pure.
 */

/** What a tab's actions open (the till's Add items, Review, Pay and the tab dialogs, W5-T1, read it). "split" moves lines to another tab (PLAN: split by moving lines). */
export type TabIntent = "add" | "review" | "checkout" | "split" | "move" | "merge" | "slips" | "cancel";

/**
 * Where a new tab opens: at a table, or at no table (eaten in, taken away). The screen hands it to the till's open-tab dialog
 * (W5-T1; Posmic keeps this type with the dialog).
 */
export type OpenTabTarget = { kind: "table"; tableId: string; tableName: string; seats: number } | { kind: "dine_in" | "pickup" };

/** The panel's one main action (U1): none for a free table. */
export type PanelMain = "markCleared" | "addItems" | "reviewAndSend" | "markServed" | null;

/**
 * free: none (the panel's "Start order" is its own button); clearing: mark it cleared; seated, served: add items;
 * ordering: review and send; ready: mark served (add items when the waiter may not serve).
 */
export function panelMainOf(state: TableState, options: { canServe: boolean }): PanelMain {
  switch (state) {
    case "free":
      return null;
    case "clearing":
      return "markCleared";
    case "seated":
    case "served":
      return "addItems";
    case "ordering":
      return "reviewAndSend";
    case "ready":
      return options.canServe ? "markServed" : "addItems";
  }
}

/** A tab opens on Add items when it has no lines yet, else on Review. */
export function openIntentOf(tab: Pick<TabSummary, "lineCount">): "add" | "review" {
  return tab.lineCount > 0 ? "review" : "add";
}

/** What tapping a table does. */
export type TapOutcome =
  | { kind: "start" }
  | { kind: "ask"; clearing: boolean }
  | { kind: "panel"; tabIds: string[] }
  | { kind: "open"; tabId: string; intent: "add" | "review" }
  | { kind: "choose"; tabIds: string[] };

/**
 * No tabs: a table waiting to be cleared asks first, any other starts a tab. With tabs: when "tap opens the order"
 * (Settings) one tab opens at once and several are chosen from; otherwise the table's panel opens (tabs oldest first).
 */
export function tapOutcome(input: { tableTabs: readonly TabSummary[] | undefined; state: TableState; tapOpensOrder: boolean }): TapOutcome {
  const tabs = [...(input.tableTabs ?? [])].sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  if (tabs.length === 0) {
    return input.state === "clearing" ? { kind: "ask", clearing: true } : { kind: "start" };
  }
  const tabIds = tabs.map((tab) => tab.id);
  if (!input.tapOpensOrder) return { kind: "panel", tabIds };
  if (tabs.length === 1) return { kind: "open", tabId: tabs[0]!.id, intent: openIntentOf(tabs[0]!) };
  return { kind: "choose", tabIds };
}
