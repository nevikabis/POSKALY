import { RESTAURANT_LIMITS } from "@/lib/restaurant/restaurant-values";
import type { CategoryChoice, KitchenStation } from "./restaurant-view";

/**
 * RST5 (D-330): a kitchen station as its dialog edits it, the bodies it sends (`POST /stations`,
 * `PATCH /stations/:id`) and what the dialog says is wrong first, by the server's rules (core's
 * restaurant/stations.ts): a name; a station that prints names its printer as the ordering till's QZ Tray
 * knows it; the default station stays switched on. Pure.
 */

export type StationOutput = KitchenStation["output"];
export const STATION_OUTPUTS: readonly StationOutput[] = ["screen", "printer", "both"];
export type PaperWidth = 58 | 80;

export interface StationDraft {
  name: string;
  output: StationOutput;
  printerName: string;
  paperWidth: PaperWidth;
  isDefault: boolean;
  isActive: boolean;
  categoryIds: string[];
}

export type StationProblem = "nameMissing" | "nameTooLong" | "printerMissing" | "printerTooLong" | "defaultOff" | "tooManyCategories";
export type StationProblems = Partial<Record<"name" | "printer" | "isDefault" | "categoryIds", StationProblem>>;

/** Whether the station's tickets go to a printer (alone or beside its screen). */
export function prints(output: StationOutput): boolean {
  return output !== "screen";
}

/** The dialog's draft: the station's own, or a new screen station (the branch's first is its default whatever is asked). */
export function draftOfStation(station?: KitchenStation | null, isFirst = false): StationDraft {
  if (!station) return { name: "", output: "screen", printerName: "", paperWidth: 80, isDefault: isFirst, isActive: true, categoryIds: [] };
  return {
    name: station.name,
    output: station.output,
    printerName: station.printer?.name ?? "",
    paperWidth: station.printer?.paperWidth ?? 80,
    isDefault: station.isDefault,
    isActive: station.isActive,
    categoryIds: [...station.categoryIds],
  };
}

export function stationProblems(draft: StationDraft): StationProblems {
  const problems: StationProblems = {};
  const name = draft.name.trim();
  if (!name) problems.name = "nameMissing";
  else if (name.length > RESTAURANT_LIMITS.stationName) problems.name = "nameTooLong";
  if (prints(draft.output)) {
    const printer = draft.printerName.trim();
    if (!printer) problems.printer = "printerMissing";
    else if (printer.length > RESTAURANT_LIMITS.printerName) problems.printer = "printerTooLong";
  }
  if (draft.isDefault && !draft.isActive) problems.isDefault = "defaultOff";
  if (draft.categoryIds.length > RESTAURANT_LIMITS.categoriesPerStation) problems.categoryIds = "tooManyCategories";
  return problems;
}

function printerOf(draft: StationDraft): { name: string; paperWidth: PaperWidth } | null {
  return prints(draft.output) ? { name: draft.printerName.trim(), paperWidth: draft.paperWidth } : null;
}

/** `POST /api/v1/restaurant/stations`'s body: a new station at the branch. */
export function createStationBody(draft: StationDraft, locationId: string) {
  return { locationId, name: draft.name.trim(), output: draft.output, printer: printerOf(draft), isDefault: draft.isDefault, categoryIds: draft.categoryIds };
}

/** `PATCH /api/v1/restaurant/stations/:id`'s body: the whole station as the dialog holds it. */
export function updateStationBody(draft: StationDraft) {
  return { name: draft.name.trim(), output: draft.output, printer: printerOf(draft), isDefault: draft.isDefault, isActive: draft.isActive, categoryIds: draft.categoryIds };
}

/**
 * Which other stations of the branch make each category (switched-on ones), by category id: the picker
 * says so beside a category, since an item then goes to each of them.
 */
export function categoryStations(stations: readonly KitchenStation[], exceptId: string | null): Map<string, string[]> {
  const made = new Map<string, string[]>();
  for (const station of stations) {
    if (station.id === exceptId || !station.isActive) continue;
    for (const id of station.categoryIds) made.set(id, [...(made.get(id) ?? []), station.name]);
  }
  return made;
}

/**
 * The business's categories no switched-on station names: their items go to the default station. RST10 (D-348): not
 * the ones kept from the kitchen (Settings → Restaurant), whose items go to no station at all.
 */
export function unroutedCategories(stations: readonly KitchenStation[], categories: readonly CategoryChoice[], neverToKitchen: readonly string[] = []): CategoryChoice[] {
  const routed = new Set(stations.filter((station) => station.isActive).flatMap((station) => station.categoryIds));
  const never = new Set(neverToKitchen);
  return categories.filter((category) => category.isActive && !routed.has(category.id) && !never.has(category.id));
}

/** The categories as the picker lists them: the ones matching the search, the station's own first, then by name. */
export function categoriesToPick(categories: readonly CategoryChoice[], chosen: readonly string[], search: string): CategoryChoice[] {
  const query = search.trim().toLowerCase();
  const picked = new Set(chosen);
  return categories
    .filter((category) => picked.has(category.id) || (category.isActive && (!query || category.name.toLowerCase().includes(query))))
    .sort((a, b) => Number(picked.has(b.id)) - Number(picked.has(a.id)) || a.name.localeCompare(b.name));
}
