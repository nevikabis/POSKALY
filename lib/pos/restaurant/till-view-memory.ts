import type { RestaurantFloor } from "./tables-model";

/**
 * RT (D-540, D-548): how the till last showed the floor (floor plan, grid, list), kept on this device, and the default for
 * a till that has none. Storage only here, and every call in try/catch: a throw, no storage or a value we do not know
 * reads as nothing stored, and a failed save is ignored. (The menu's views, Photos and Compact, come with Add items, W5-T1.)
 */

export type FloorViewMode = "floor" | "grid" | "list";

const FLOOR_VIEW_KEY = "posify.rtill.floorView";

function read<T extends string>(key: string, allowed: readonly T[]): T | null {
  try {
    const value = globalThis.localStorage?.getItem(key);
    return allowed.includes(value as T) ? (value as T) : null;
  } catch {
    return null;
  }
}

function save(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // A full or blocked storage: the choice lasts until the page reloads.
  }
}

export function readFloorView(): FloorViewMode | null {
  return read(FLOOR_VIEW_KEY, ["floor", "grid", "list"]);
}

export function saveFloorView(view: FloorViewMode): void {
  save(FLOOR_VIEW_KEY, view);
}

/** The floor plan is drawn: some floor has two or more tables that do not all sit at the same (x, y). */
export function planDrawn(floors: readonly RestaurantFloor[]): boolean {
  return floors.some((floor) => {
    if (floor.tables.length < 2) return false;
    const first = floor.tables[0]!;
    return floor.tables.some((table) => table.x !== first.x || table.y !== first.y);
  });
}

/** The saved view; else grid on a narrow screen (under 768 px); else the plan when it is drawn, else grid. */
export function defaultFloorView(input: { floors: readonly RestaurantFloor[]; narrow: boolean }): FloorViewMode {
  const stored = readFloorView();
  if (stored) return stored;
  if (input.narrow) return "grid";
  return planDrawn(input.floors) ? "floor" : "grid";
}
