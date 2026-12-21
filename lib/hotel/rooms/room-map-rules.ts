import type { HotelHousekeepingState, HotelOccupancyState } from "@/lib/pg/schema";

/**
 * D-820 (POS-097): the room map's rules, pure: the one state a room shows, and the order its floors and rooms stand in. The
 * reads are room-map.ts.
 */

/** What a room shows on the map, the first that holds (`roomMapState`). */
export const ROOM_MAP_STATES = ["out_of_order", "due_out", "occupied", "dirty", "booked", "free"] as const;
export type RoomMapState = (typeof ROOM_MAP_STATES)[number];

export interface RoomMapFacts {
  outOfOrderToday: boolean;
  occupancy: HotelOccupancyState;
  housekeeping: HotelHousekeepingState;
  /** The departure day of the guests in the room; null: no stay is known there. */
  stayDeparture: string | null;
  /** A booking still to arrive is assigned to the room tonight. */
  arriving: boolean;
}

/**
 * Out of order, then due out (guests in the room whose departure is today or past), occupied, dirty (vacant, not cleaned yet),
 * booked (a booking still to arrive has it tonight), free. A room is in use when the desk marked it occupied or when a stay in
 * the house sleeps there: either alone is enough, so a room is never offered over a guest.
 */
export function roomMapState(facts: RoomMapFacts, today: string): RoomMapState {
  if (facts.outOfOrderToday) return "out_of_order";
  if (facts.occupancy === "occupied" || facts.stayDeparture !== null) return facts.stayDeparture !== null && facts.stayDeparture <= today ? "due_out" : "occupied";
  if (facts.housekeeping === "dirty") return "dirty";
  return facts.arriving ? "booked" : "free";
}

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Text in the order people count: "2" before "10", "A-9" before "A-12". */
export const compareNatural = (a: string, b: string): number => natural.compare(a, b);

/** The level a floor's own words name: "Basement 2" is -2, "Ground", "G" and "Lobby" are 0, "3", "3rd floor" and "Level 3" are 3; null: a name alone ("Garden wing"). */
export function floorLevel(floor: string): number | null {
  const words = floor.trim().toLowerCase();
  const basement = /^(?:b|basement|lower ground|lg)\s*-?\s*(\d*)(?:\s*floor)?$/.exec(words);
  if (basement) return -Number(basement[1] || 1);
  if (/^(?:g|gf|g\/f|ground|ground floor|lobby)$/.test(words)) return 0;
  const level = /^(?:floor|level|f|l)?\s*(-?\d+)(?:st|nd|rd|th)?(?:\s*(?:floor|level|f))?$/.exec(words);
  return level ? Number(level[1]) : null;
}

export interface FloorName {
  building: string | null;
  floor: string | null;
}

/** Floors as they stand: by building (the rooms without one first), from the lowest level up, then floors known by a name alone, then the rooms without a floor. */
export function compareFloors(a: FloorName, b: FloorName): number {
  if ((a.building === null) !== (b.building === null)) return a.building === null ? -1 : 1;
  const building = compareNatural(a.building ?? "", b.building ?? "");
  if (building !== 0) return building;
  if (a.floor === null || b.floor === null) return a.floor === b.floor ? 0 : a.floor === null ? 1 : -1;
  const levelA = floorLevel(a.floor);
  const levelB = floorLevel(b.floor);
  if (levelA !== null && levelB !== null && levelA !== levelB) return levelA - levelB;
  if ((levelA === null) !== (levelB === null)) return levelA === null ? 1 : -1;
  return compareNatural(a.floor, b.floor);
}

/** One key per building and floor, whatever case they were typed in ("Ground" and "ground" are one floor). */
export const floorKey = ({ building, floor }: FloorName): string => JSON.stringify([building?.toLowerCase() ?? null, floor?.toLowerCase() ?? null]);
