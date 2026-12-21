import { itemStatesOfSummary } from "./item-states";
import type { TableState, TabSummary } from "./tables-model";

/**
 * TABLES-VIEW-2 §4.3: where a table's order stands on the five steps every progress mark draws (Seated, Ordered, Kitchen,
 * Served, Paid), as 0..4; null where there is no order to show (a free table). The one rule the card, the plan
 * tile, the list row and the panel read, so the four never disagree. Pure.
 * (Posmic also moves a tab whose bill is paid in parts to Paid; parts are deferred to v1.2.)
 */
export type OrderStage = 0 | 1 | 2 | 3 | 4;

/** The steps, in order: the panel's labels (`restaurant.till.rt.panel.stages.<key>`). */
export const ORDER_STAGES = ["seated", "ordered", "kitchen", "served", "paid"] as const;

export function orderStageOf(state: TableState, tabs: readonly TabSummary[]): OrderStage | null {
  if (state === "free") return null;
  if (state === "clearing") return 4;
  if (state === "seated") return 0;
  if (state === "ordering") return 1;
  // Ready at the pass is still the kitchen's step: the food is done but not served.
  if (state === "ready") return 2;
  // `served`: every item went to the kitchen. Any still being made keeps the table at Kitchen; all served moves it on.
  let inKitchen = 0;
  for (const tab of tabs) {
    const states = itemStatesOfSummary(tab);
    inKitchen += states.inKitchen + states.ready;
  }
  return inKitchen > 0 ? 2 : 3;
}
