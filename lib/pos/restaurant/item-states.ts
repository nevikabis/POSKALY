import type { TabSummary } from "./tables-model";

/**
 * RT (R2, A14): where a tab's items stand, in numbers: not sent, held, in the kitchen, ready, served. The Item-state bar
 * (D4.15) and the table card read them; the screens say the words. The review screen's per-line groups (`itemStatesOfTab`,
 * `groupLines`) come with the till's Review (W5-T1). Pure.
 */

export interface ItemStates {
  notSent: number;
  held: number;
  inKitchen: number;
  ready: number;
  served: number;
}

/** The items' states from a tab's summary (the floor's read has no lines). */
export function itemStatesOfSummary(tab: TabSummary): ItemStates {
  return {
    notSent: tab.kitchenUnsentCount,
    held: tab.kitchenHeldCount,
    inKitchen: tab.kitchen.waitingQty,
    ready: tab.kitchen.readyQty,
    served: tab.kitchen.servedQty,
  };
}
