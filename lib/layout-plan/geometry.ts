/**
 * A plan on a grid: things with a place and a size in whole grid units (a restaurant's tables, a hotel's rooms; the API's `x`, `y`,
 * `width` and `height`): where a dragged one lands, how big the canvas is drawn, which ones sit on one another, where a new one
 * goes, and which places changed since the last save. Pure. First written for the floor plan editor (RST5, D-330); shared since
 * D-820 (lib/restaurant/floor-layout.ts and lib/hotel/room-plan.ts add what is the tables' and the rooms' own).
 */

/** The contracts' bounds: a place is 0–1000 grid units from the top or left edge, a size 1–100. */
export const PLAN_LIMITS = { place: 1000, size: 100 } as const;

/** The canvas never draws smaller than this, so an empty plan still has room to lay out. */
export const MIN_CANVAS = { cols: 24, rows: 14 } as const;

/** Room drawn past the furthest item, so it can always be dragged further out. */
const CANVAS_MARGIN = 4;

export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, 0–315 in steps of 45 (the item turns; its footprint on the grid does not). Absent: 0. */
  rotation?: number;
}

/** A turn is a step of this many degrees. */
export const ROTATION_STEP = 45;

/** The rotation a quarter-eighth turn on from this one, kept to 0–315. */
export function nextRotation(rotation: number | null | undefined): number {
  const turned = (Math.round((rotation ?? 0) / ROTATION_STEP) * ROTATION_STEP + ROTATION_STEP) % 360;
  return turned < 0 ? turned + 360 : turned;
}

export type Placed = Place & { id: string };

/** A whole number inside [min, max]. */
function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** A place kept inside the contract's bounds: the size whole and 1–100, the corner whole and on the grid; a rotation (if it has one) is kept. */
export function clampPlace(place: Place): Place {
  const width = clampInt(place.width, 1, PLAN_LIMITS.size);
  const height = clampInt(place.height, 1, PLAN_LIMITS.size);
  return {
    x: clampInt(place.x, 0, PLAN_LIMITS.place - width),
    y: clampInt(place.y, 0, PLAN_LIMITS.place - height),
    width,
    height,
    ...(place.rotation === undefined ? {} : { rotation: place.rotation }),
  };
}

/** Where an item lands when dragged by (dx, dy) pixels on a grid of `cell` pixels: to the nearest cell, inside the bounds. */
export function dragTo(start: Place, dx: number, dy: number, cell: number): Place {
  return clampPlace({ ...start, x: start.x + dx / cell, y: start.y + dy / cell });
}

/** Where an item lands when its bottom right corner is dragged by (dx, dy) pixels on a grid of `cell` pixels: its corner stays, its size follows (1 cell at least). */
export function resizeTo(start: Place, dx: number, dy: number, cell: number): Place {
  return clampPlace({ ...start, width: start.width + dx / cell, height: start.height + dy / cell });
}

/** The canvas's size in cells: the furthest item plus a margin, never under the minimum. */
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

/** The items that sit on another one, by id: an editor marks them, since a plan would draw them on top of each other. */
export function overlapping(items: readonly Placed[]): Set<string> {
  const found = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (overlap(items[i]!, items[j]!)) {
        found.add(items[i]!.id);
        found.add(items[j]!.id);
      }
    }
  }
  return found;
}

/** Every two items that sit on one another, as ids in the order given: an editor names them, since marking alone does not say with what. */
export function overlappingPairs(items: readonly Placed[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (overlap(items[i]!, items[j]!)) pairs.push([items[i]!.id, items[j]!.id]);
    }
  }
  return pairs;
}

/**
 * Where a new item of this size goes: the first place, row by row from the top left within the canvas's
 * least width (so it lands in view), that keeps a cell clear of every item on the plan; below them all
 * when no row has room.
 */
export function freeSpot(items: readonly Place[], size: Pick<Place, "width" | "height">): Pick<Place, "x" | "y"> {
  const cols = MIN_CANVAS.cols;
  const padded = (place: Place): Place => ({ x: place.x - 1, y: place.y - 1, width: place.width + 2, height: place.height + 2 });
  const lastRow = items.reduce((most, place) => Math.max(most, place.y + place.height), 0);
  for (let y = 1; y <= lastRow + 1; y += 1) {
    for (let x = 1; x + size.width <= cols - 1; x += 1) {
      const candidate = { x, y, ...size };
      if (!items.some((item) => overlap(padded(item), candidate))) return { x, y };
    }
  }
  return { x: 1, y: lastRow + 2 };
}

/** The items whose place differs from the saved one: what a layout's save sends. */
export function layoutChanges(saved: readonly Placed[], current: ReadonlyMap<string, Place>): Placed[] {
  const changed: Placed[] = [];
  for (const item of saved) {
    const now = current.get(item.id);
    if (!now) continue;
    const turned = (now.rotation ?? 0) !== (item.rotation ?? 0);
    if (now.x !== item.x || now.y !== item.y || now.width !== item.width || now.height !== item.height || turned) changed.push({ id: item.id, ...now });
  }
  return changed;
}

/** An item moved one cell by an arrow key (the canvas's keyboard way to lay out), inside the bounds. */
export function nudge(place: Place, key: string): Place | null {
  const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const move = step[key];
  if (!move) return null;
  return clampPlace({ ...place, x: place.x + move[0], y: place.y + move[1] });
}

/** An item made one cell wider or taller (right and down) or narrower or shorter (left and up) by an arrow key, inside the bounds; null for any other key. */
export function resizeByKey(place: Place, key: string): Place | null {
  const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const move = step[key];
  if (!move) return null;
  return clampPlace({ ...place, width: place.width + move[0], height: place.height + move[1] });
}
