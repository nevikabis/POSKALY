import { RESTAURANT_PATHS } from "./restaurant-view";
import type { RestaurantSetupStatus } from "./setup-status";

/**
 * RST13 (RG-08, D-371): Settings → Restaurant's set-up checklist, pure: what the restaurant has ready
 * (GET /api/restaurant/setup) as four steps, each done, to do, or optional (a kitchen of
 * screens prints nothing, and that is right).
 */

export type { RestaurantSetupStatus };

/** What the checklist counts: the set-up status without the open orders (O4 reads those, the checklist does not). */
export type SetupCounts = Omit<RestaurantSetupStatus, "openTabs">;

export type SetupStepKey = "tables" | "stations" | "modifiers" | "printers" | "vat" | "serviceCharge";
export type SetupStepState = "done" | "todo" | "optional";

export interface SetupStep {
  key: SetupStepKey;
  state: SetupStepState;
  /** The figures the step's sentence names. */
  values: Record<string, number>;
  href: string;
}

export function setupSteps(status: SetupCounts): SetupStep[] {
  return [
    { key: "tables", state: status.tables > 0 ? "done" : "todo", values: { count: status.tables }, href: RESTAURANT_PATHS.floors },
    { key: "stations", state: status.stations > 0 ? "done" : "todo", values: { count: status.stations }, href: RESTAURANT_PATHS.stations },
    {
      key: "modifiers",
      // No group at all is a choice (a menu without options); a group no item offers is set up halfway.
      state: status.groups === 0 ? "optional" : status.linkedGroups === status.groups ? "done" : "todo",
      values: { linked: status.linkedGroups, total: status.groups },
      href: RESTAURANT_PATHS.modifiers,
    },
    { key: "printers", state: status.printerStations > 0 ? "done" : "optional", values: { count: status.printerStations }, href: RESTAURANT_PATHS.stations },
    // Posmic D-817 (R9): VAT, the shop's own Settings → Tax in Posify (posmic's "ask support" left out).
    ...(status.vatSet !== undefined ? [{ key: "vat" as const, state: (status.vatSet ? "done" : "todo") as SetupStepState, values: {}, href: "/settings/tax" }] : []),
    // --- rst-t3 --- The service charge (Settings → Restaurant): a choice, so none is optional.
    ...(status.serviceChargePercent !== undefined
      ? [{ key: "serviceCharge" as const, state: (status.serviceChargePercent > 0 ? "done" : "optional") as SetupStepState, values: { percent: status.serviceChargePercent }, href: "/settings/restaurant" }]
      : []),
  ];
}

/** Every step that must be done is. */
export function setupComplete(steps: readonly SetupStep[]): boolean {
  return steps.every((step) => step.state !== "todo");
}
