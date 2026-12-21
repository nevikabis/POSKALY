import type { FloorPlan as FloorPlanView, FloorView, TableView } from "./floor-plan";
import type { ModifierGroupListItem as ModifierGroupListItemView, ModifierGroupView, ModifierOptionView } from "./modifiers";
import type { PrintTill } from "@/lib/settings/sections/restaurant";
import type { SoldOutView } from "./sold-out";
import type { KitchenSetup as KitchenSetupView, StationView } from "./stations";
import type { LineKitchen, TabKitchenSummary } from "./kitchen-lines";
import type { TabLineView, TabSummary as TabSummaryRow } from "./tab-store";

/**
 * RST5 (D-330): what the back office's restaurant pages draw, as the services and the routes answer it, and the branch
 * a page opens at. The wire shapes are the services' own views (one type each: the routes send them as they are).
 * Type-only imports: nothing of the services' server code reaches a browser bundle. Pure.
 */

export type FloorPlan = FloorPlanView;
export type RestaurantFloor = FloorView;
export type RestaurantTable = TableView;
export type ModifierGroup = ModifierGroupView;
/** RST13 (RG-08): a group as the Modifiers page lists it, with how many items offer it. */
export type ModifierGroupListItem = ModifierGroupListItemView;
export type ModifierOption = ModifierOptionView;
export type KitchenSetup = KitchenSetupView;
export type KitchenStation = StationView;
export type { KitchenTicket } from "./kitchen-board";

/** A tab on the floor as `GET /api/restaurant/tabs` sends it: the service's summary with its instants as ISO text. */
export type TabSummaryView = Omit<TabSummaryRow, "openedAt" | "updatedAt" | "kitchen"> & {
  openedAt: string;
  updatedAt: string;
  kitchen: Omit<TabKitchenSummary, "readySince"> & { readySince: string | null };
};

/**
 * One line of a tab as the till's order sees it (W5-T1): the service's line without its server-side pricing source and
 * combo parts (`tabWire`), its instants as ISO text.
 */
export type TabOrderLineView = Omit<TabLineView, "priceSource" | "combo" | "kitchen"> & {
  kitchen: (Omit<LineKitchen, "readyAt"> & { readyAt: string | null }) | null;
};

/** A tab with every line, as `GET /api/restaurant/tabs/:id` and the tab's writes answer it: what the till's order works on. */
export type TabOrderView = Omit<TabSummaryView, "lineCount"> & { lines: TabOrderLineView[] };

/** A tab with its lines, as far as the floor reads them: the tickets of its food that is ready at the pass. */
export interface TabWithLinesView {
  id: string;
  lines: Array<{ status: string; kitchen: { status: string; readyTicketIds: string[] } | null }>;
}

/** `GET /api/restaurant/changes`: the branch's change counter (D6) and whether it moved past the `since` asked. */
export interface BranchChangesView {
  locationId: string;
  seq: number;
  changed: boolean;
}

/** A branch a page may open at: the shell's working-branch switcher's (the person's active branches, the default first). */
export interface BranchChoice {
  id: string;
  name: string;
}

/** A category a station may make: the business's, by name. */
export interface CategoryChoice {
  id: string;
  name: string;
  isActive: boolean;
}

/** RST13 (RG-08): a page of the Modifiers list, with the cursor of the next one. */
export interface GroupsPage {
  items: ModifierGroupListItem[];
  nextCursor: string | null;
}

/** A till of a branch, as the Printing till card offers it. */
export interface PrintTillChoice {
  id: string;
  name: string;
  code: string;
}

/**
 * What the Kitchen stations page reads for a branch. What a role may not read is `null`, never empty: an empty list
 * saved back would wipe the real one (the never-to-the-kitchen categories, the printing tills).
 */
export interface StationsReads {
  setup: KitchenSetup;
  categories: CategoryChoice[];
  /** RST10 (D-348, RG-05): the category ids Settings → Restaurant keeps from the kitchen. */
  neverToKitchen: string[] | null;
  /** CG-KP (D-473): every branch's printing till (Settings → Restaurant's `printTills`). */
  printTills: PrintTill[] | null;
  /** CG-KP (D-473): the branch's switched-on registers, to choose its printing till from. */
  registers: PrintTillChoice[] | null;
  /** The Restaurant section's fingerprint (`_meta.sectionVersions`) the cards that save it hand back; null when the person may not read the section. */
  settingsVersion: string | null;
}

/** The pages' paths, in the app's spelling (the locale boundary adds the prefix). */
export const RESTAURANT_PATHS = {
  floors: "/restaurant/floors",
  modifiers: "/restaurant/modifiers",
  stations: "/restaurant/stations",
  /** RST7 (D-337): the kitchen display, a page of the kitchen's own (`restaurant.kitchen`). */
  kitchen: "/restaurant/kitchen",
  /** CG-08, CG-09 (D-460): what is sold out today (`restaurant.manage` or `restaurant.kitchen`). */
  menu: "/restaurant/menu",
  /** CG-TB (D-464): the branch's tables now, the till's floor in the back office (`restaurant.tables`). */
  tables: "/restaurant/tables",
} as const;

/**
 * The branch a page opens at: the one the address names (`?branch=`) when it is the person's, else the
 * working branch (the header's switcher), else the person's only branch. Null when they work at none (the page says
 * so) and when they work at several and none is picked ("All my branches": the page asks for one, UI spec S2).
 */
export function branchToOpen(branches: readonly BranchChoice[], asked: string | null | undefined, working: string | null | undefined): BranchChoice | null {
  const find = (id: string | null | undefined) => (id ? branches.find((branch) => branch.id === id) : undefined);
  return find(asked) ?? find(working) ?? (branches.length === 1 ? branches[0]! : null);
}

/** A query value as one string: Next hands `string | string[] | undefined`. */
export function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/** The rule of a modifier group in words' parts: how many the till asks for. */
export type SelectionRule = { kind: "exactly"; count: number } | { kind: "between"; min: number; max: number } | { kind: "upTo"; max: number } | { kind: "atLeast"; min: number } | { kind: "any" };

export function selectionRuleOf(group: Pick<ModifierGroup, "minSelect" | "maxSelect">): SelectionRule {
  const { minSelect: min, maxSelect: max } = group;
  if (max === null) return min > 0 ? { kind: "atLeast", min } : { kind: "any" };
  if (min === max) return { kind: "exactly", count: min };
  if (min === 0) return { kind: "upTo", max };
  return { kind: "between", min, max };
}

/** A service's view as its route sends it: each `Date` an ISO string (JSON). */
export type Wire<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };

/** CG-08 (D-460): an item sold out at a branch now, as Restaurant → Menu availability reads it. */
export type SoldOut = Wire<SoldOutView>;
