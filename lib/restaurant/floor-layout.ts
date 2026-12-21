import type { RestaurantTable } from "./restaurant-view";

/**
 * RST5 (D-330): the floor plan editor's rules, in the API's grid units (a table's `x`, `y`, `width` and
 * `height`, RST1's contract): where a dragged table lands, how big the canvas is drawn, which tables sit on
 * one another, where a new table goes, what it is called, and which places changed since the last save.
 * Pure: the canvas (components/restaurant/floor-canvas.tsx) draws what these answer.
 */

/** The contract's bounds: a place is 0–1000 grid units from the top or left edge, a size 1–100. */
export const GRID_LIMITS = { place: 1000, size: 100, seats: 100, tableName: 30, floorName: 60 } as const;

/** The canvas never draws smaller than this, so an empty floor still has room to lay out. */
export const MIN_CANVAS = { cols: 24, rows: 14 } as const;

/** Room drawn past the furthest table, so a table can always be dragged further out. */
const CANVAS_MARGIN = 4;

export type TableShape = RestaurantTable["shape"];
export const TABLE_SHAPES: readonly TableShape[] = ["square", "round", "rectangle"];

export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, 0–315 in steps of 45 (the table and its chairs turn; its footprint on the grid does not). Absent: 0. */
  rotation?: number;
}

/** A turn is a step of this many degrees. */
export const ROTATION_STEP = 45;

/** The rotation a quarter-eighth turn on from this one, kept to 0–315. */
export function nextRotation(rotation: number | null | undefined): number {
  const turned = (Math.round((rotation ?? 0) / ROTATION_STEP) * ROTATION_STEP + ROTATION_STEP) % 360;
  return turned < 0 ? turned + 360 : turned;
}

type Placed = Place & { id: string };

/** The size a new table of a shape takes: a rectangle seats a long side. */
export function defaultSize(shape: TableShape): Pick<Place, "width" | "height"> {
  return shape === "rectangle" ? { width: 3, height: 2 } : { width: 2, height: 2 };
}

/** A whole number inside [min, max]. */
function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** A place kept inside the contract's bounds: the size whole and 1–100, the corner whole and on the grid; a rotation (if it has one) is kept. */
export function clampPlace(place: Place): Place {
  const width = clampInt(place.width, 1, GRID_LIMITS.size);
  const height = clampInt(place.height, 1, GRID_LIMITS.size);
  return {
    x: clampInt(place.x, 0, GRID_LIMITS.place - width),
    y: clampInt(place.y, 0, GRID_LIMITS.place - height),
    width,
    height,
    ...(place.rotation === undefined ? {} : { rotation: place.rotation }),
  };
}

/** Where a table lands when dragged by (dx, dy) pixels on a grid of `cell` pixels: to the nearest cell, inside the bounds. */
export function dragTo(start: Place, dx: number, dy: number, cell: number): Place {
  return clampPlace({ ...start, x: start.x + dx / cell, y: start.y + dy / cell });
}

/** The canvas's size in cells: the furthest table plus a margin, never under the minimum. */
export function canvasSize(places: readonly Place[]): { cols: number; rows: number } {
  let cols: number = MIN_CANVAS.cols;
  let rows: number = MIN_CANVAS.rows;
  for (const place of places) {
    cols = Math.max(cols, place.x + place.width + CANVAS_MARGIN);
    rows = Math.max(rows, place.y + place.height + CANVAS_MARGIN);
  }
  return { cols, rows };
}

function overlap(a: Place, b: Place): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** The tables that sit on another one, by id: the editor marks them, since the till would draw them on top of each other. */
export function overlapping(tables: readonly Placed[]): Set<string> {
  const found = new Set<string>();
  for (let i = 0; i < tables.length; i += 1) {
    for (let j = i + 1; j < tables.length; j += 1) {
      if (overlap(tables[i]!, tables[j]!)) {
        found.add(tables[i]!.id);
        found.add(tables[j]!.id);
      }
    }
  }
  return found;
}

/**
 * Where a new table of this size goes: the first place, row by row from the top left within the canvas's
 * least width (so it lands in view), that keeps a cell clear of every table on the floor; below them all
 * when no row has room.
 */
export function freeSpot(tables: readonly Place[], size: Pick<Place, "width" | "height">): Pick<Place, "x" | "y"> {
  const cols = MIN_CANVAS.cols;
  const padded = (place: Place): Place => ({ x: place.x - 1, y: place.y - 1, width: place.width + 2, height: place.height + 2 });
  const lastRow = tables.reduce((most, place) => Math.max(most, place.y + place.height), 0);
  for (let y = 1; y <= lastRow + 1; y += 1) {
    for (let x = 1; x + size.width <= cols - 1; x += 1) {
      const candidate = { x, y, ...size };
      if (!tables.some((table) => overlap(padded(table), candidate))) return { x, y };
    }
  }
  return { x: 1, y: lastRow + 2 };
}

/**
 * The name a new table is offered: the next number after the highest the branch's tables end with, under
 * the prefix that table has ("T8" → "T9", "Table 12" → "Table 13"); "T1" on an empty branch. The person may
 * type any other; a name the branch has is the API's to refuse.
 */
export function nextTableName(names: readonly string[]): string {
  let best: { prefix: string; number: number } | null = null;
  for (const name of names) {
    const match = /^(.*?)(\d+)$/.exec(name.trim());
    if (!match) continue;
    const number = Number(match[2]);
    if (!best || number > best.number) best = { prefix: match[1]!, number };
  }
  if (!best) return "T1";
  return `${best.prefix}${best.number + 1}`.slice(0, GRID_LIMITS.tableName);
}

/** The tables whose place differs from the saved one: the layout route's body (`PUT /floors/:id/layout`). */
export function layoutChanges(saved: readonly Placed[], current: ReadonlyMap<string, Place>): Placed[] {
  const changed: Placed[] = [];
  for (const table of saved) {
    const now = current.get(table.id);
    if (!now) continue;
    const turned = (now.rotation ?? 0) !== (table.rotation ?? 0);
    if (now.x !== table.x || now.y !== table.y || now.width !== table.width || now.height !== table.height || turned) changed.push({ id: table.id, ...now });
  }
  return changed;
}

/** How far an arrow key moves a table: one cell, five with Shift. */
export const NUDGE_STEP = { cell: 1, large: 5 } as const;

/** A table moved by an arrow key (the canvas's keyboard way to lay out; `large`: Shift is held), inside the bounds. */
export function nudge(place: Place, key: string, large = false): Place | null {
  const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const move = step[key];
  if (!move) return null;
  const by = large ? NUDGE_STEP.large : NUDGE_STEP.cell;
  return clampPlace({ ...place, x: place.x + move[0] * by, y: place.y + move[1] * by });
}
