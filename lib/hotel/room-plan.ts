import type { Place } from "@/lib/layout-plan/geometry";

/**
 * D-820 (POS-097): how a floor of hotel rooms stands on the map, in the plan's grid units, and what is drawn from it. Pure; the map
 * (components/hotel/room-map) and the layout editor read the same answers.
 */

/** One grid unit at scale 1, in px. */
export const ROOM_UNIT = 40;
/** The size a room takes while nobody placed it: 160 × 120 px at scale 1. */
export const ROOM_SIZE = { width: 4, height: 3 } as const;
/** A side of a corridor is at most this long: a bigger floor gets a second corridor under the first, so it fits a screen. */
const ROOMS_PER_SIDE = 7;
const CORRIDOR = 1;

/**
 * The automatic layout: the rooms in their order, along corridors, the first half above and the second half below ("101 to 105"
 * face "106 to 110"), starting at row `top`.
 */
export function automaticPlaces(ids: readonly string[], top = 0): Map<string, Place> {
  const places = new Map<string, Place>();
  if (!ids.length) return places;
  const corridors = Math.ceil(ids.length / (ROOMS_PER_SIDE * 2));
  const side = Math.ceil(ids.length / (corridors * 2));
  const step = ROOM_SIZE.height * 2 + CORRIDOR;
  ids.forEach((id, index) => {
    const row = Math.floor(index / side);
    const below = row % 2;
    places.set(id, { x: (index % side) * ROOM_SIZE.width, y: top + Math.floor(row / 2) * step + below * (ROOM_SIZE.height + CORRIDOR), ...ROOM_SIZE });
  });
  return places;
}

/** Every room's place: the saved ones where they are, the others laid out below them, so that no automatic place covers a saved one. */
export function floorPlaces(rooms: ReadonlyArray<{ id: string; place: Place | null }>): Map<string, Place> {
  const saved = rooms.flatMap((room) => (room.place ? [[room.id, room.place] as const] : []));
  const top = saved.reduce((lowest, [, place]) => Math.max(lowest, place.y + place.height + CORRIDOR), 0);
  return new Map([...saved, ...automaticPlaces(rooms.filter((room) => !room.place).map((room) => room.id), top)]);
}

/** The free stretches between the rooms along one axis, from the first room to the last. */
function gapsAlong(spans: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let reached: number | null = null;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (reached !== null && from > reached) gaps.push([reached, from]);
    reached = Math.max(reached ?? to, to);
  }
  return gaps;
}

/**
 * The floor's corridors: every band across the plan that no room stands in, lying between rooms; on a floor without one, the
 * bands down the plan. Read from the rooms, so a layout drawn by hand has its corridors too.
 */
export function corridorsOf(places: readonly Place[]): Place[] {
  if (!places.length) return [];
  const left = Math.min(...places.map((place) => place.x));
  const right = Math.max(...places.map((place) => place.x + place.width));
  const top = Math.min(...places.map((place) => place.y));
  const bottom = Math.max(...places.map((place) => place.y + place.height));
  const across = gapsAlong(places.map((place) => [place.y, place.y + place.height] as const)).map(([from, to]) => ({ x: left, y: from, width: right - left, height: to - from }));
  if (across.length) return across;
  return gapsAlong(places.map((place) => [place.x, place.x + place.width] as const)).map(([from, to]) => ({ x: from, y: top, width: to - from, height: bottom - top }));
}

export interface FloorPlan<R> {
  /** In reading order: row by row, then left to right (the tab order too). */
  rooms: Array<{ room: R; place: Place }>;
  corridors: Place[];
  /** The plan's size in grid units; every place is counted from its top left corner. */
  cols: number;
  rows: number;
}

/** A floor as the map draws it: the plan starts at its first room, whatever corner of the grid it was laid out in. */
export function floorPlanOf<R extends { id: string; place: Place | null }>(rooms: readonly R[]): FloorPlan<R> {
  const places = floorPlaces(rooms);
  const all = [...places.values()];
  if (!all.length) return { rooms: [], corridors: [], cols: 0, rows: 0 };
  const left = Math.min(...all.map((place) => place.x));
  const top = Math.min(...all.map((place) => place.y));
  const moved = (place: Place): Place => ({ ...place, x: place.x - left, y: place.y - top });
  return {
    rooms: rooms.map((room) => ({ room, place: moved(places.get(room.id)!) })).sort((a, b) => a.place.y - b.place.y || a.place.x - b.place.x),
    corridors: corridorsOf(all).map(moved),
    cols: Math.max(...all.map((place) => place.x + place.width)) - left,
    rows: Math.max(...all.map((place) => place.y + place.height)) - top,
  };
}

/** Between two floors drawn one under the other, in grid units: the lower one's name stands in it. */
const FLOOR_GAP = 0.75;
/** A corridor of a floor drawn among others: a thin band, so that more floors fit the screen. */
const THIN_CORRIDOR = 0.5;

/** The floor with its corridors drawn thin: what stands below one moves up by what it lost. */
function compact<R>(plan: FloorPlan<R>): FloorPlan<R> {
  const across = plan.corridors.filter((band) => band.width === plan.cols && band.height > THIN_CORRIDOR);
  const lift = (y: number) => across.reduce((sum, band) => (band.y + band.height <= y ? sum + band.height - THIN_CORRIDOR : sum), 0);
  return {
    ...plan,
    rooms: plan.rooms.map(({ room, place }) => ({ room, place: { ...place, y: place.y - lift(place.y) } })),
    corridors: plan.corridors.map((band) => ({ ...band, y: band.y - lift(band.y), height: across.includes(band) ? THIN_CORRIDOR : band.height })),
    rows: plan.rows - lift(plan.rows),
  };
}

export interface StackedPlan<R> extends FloorPlan<R> {
  /** Where each floor's name stands (a row over its rooms). */
  titles: Array<{ key: string; place: Place }>;
}

/** POS-097: every floor on one plan, one under the other in their order, each with its name over it: a small hotel at a glance. `stretch` widens the rooms where the screen is wider than the plan. */
export function stackedPlanOf<R extends { id: string; place: Place | null }>(floors: ReadonlyArray<{ key: string; rooms: readonly R[] }>, stretch = 1): StackedPlan<R> {
  const stacked: StackedPlan<R> = { rooms: [], corridors: [], titles: [], cols: 0, rows: 0 };
  for (const floor of floors) {
    const plan = compact(floorPlanOf(floor.rooms));
    if (!plan.rooms.length) continue;
    const top = stacked.rows + FLOOR_GAP;
    const down = (place: Place): Place => ({ ...place, x: place.x * stretch, width: place.width * stretch, y: place.y + top });
    stacked.titles.push({ key: floor.key, place: { x: 0, y: top - FLOOR_GAP, width: plan.cols * stretch, height: FLOOR_GAP } });
    stacked.rooms.push(...plan.rooms.map(({ room, place }) => ({ room, place: down(place) })));
    stacked.corridors.push(...plan.corridors.map(down));
    stacked.cols = Math.max(stacked.cols, plan.cols * stretch);
    stacked.rows = top + plan.rows;
  }
  return stacked;
}

/** The least size a room's tile reads at, in px: its number, its state's word and a guest. */
const READABLE = { width: 116, height: 88 } as const;

/** How far a floor may be scaled: never so small that its smallest room stops reading (the plan scrolls then), a little up to fill the screen. */
export function floorScale(places: readonly Place[]): { min: number; max: number } {
  const narrowest = Math.min(...places.map((place) => place.width)) * ROOM_UNIT;
  const lowest = Math.min(...places.map((place) => place.height)) * ROOM_UNIT;
  const min = places.length ? Math.min(3, Math.max(0.5, READABLE.width / narrowest, READABLE.height / lowest)) : 1;
  return { min, max: Math.max(min, 1.3) };
}
