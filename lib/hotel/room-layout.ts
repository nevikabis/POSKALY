import { overlappingPairs, type Place } from "@/lib/layout-plan/geometry";
import { automaticPlaces, floorPlaces } from "@/lib/hotel/room-plan";

/**
 * D-820 (POS-097): the room layout editor's rules, pure. The editor shows every room of the branch where it stands: a saved place
 * where there is one, else where the automatic layout puts it (`base`). What the person changed since the last save is the `draft`
 * (a place per room, kept only while it differs from its base), so Undo is clearing it and the leave guard asks while it is not empty.
 */

/** One grid unit in the editor, in px: a room of the automatic size is 128 × 96, wide enough for its number and type. */
export const EDIT_CELL = 32;

export interface LayoutRoom {
  id: string;
  number: string;
  floorKey: string;
  roomType: { name: string };
  place: Place | null;
}

export type RoomPlaces = ReadonlyMap<string, Place>;

const samePlace = (a: Place, b: Place) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** Every room's place before any change: its saved place, or its automatic one (laid out floor by floor, below the floor's saved rooms). */
export function basePlaces(rooms: readonly LayoutRoom[]): Map<string, Place> {
  const floors = new Map<string, LayoutRoom[]>();
  for (const room of rooms) floors.set(room.floorKey, [...(floors.get(room.floorKey) ?? []), room]);
  return new Map([...floors.values()].flatMap((onFloor) => [...floorPlaces(onFloor)]));
}

/** The places as drawn: the draft over the base. */
export function placesWithDraft(base: RoomPlaces, draft: RoomPlaces): Map<string, Place> {
  return new Map([...base].map(([id, place]) => [id, draft.get(id) ?? place]));
}

/** The draft with this room put at `place`; a room put back where it started leaves the draft. */
export function draftWith(draft: RoomPlaces, base: RoomPlaces, id: string, place: Place): Map<string, Place> {
  const next = new Map(draft);
  const start = base.get(id);
  if (start && samePlace(start, place)) next.delete(id);
  else next.set(id, { x: place.x, y: place.y, width: place.width, height: place.height });
  return next;
}

export interface RoomOverlap {
  /** The two rooms that sit on one another: their ids and their numbers. */
  ids: [string, string];
  numbers: [string, string];
}

/** The rooms that sit on another room of their floor (a plan is drawn floor by floor), in floor and then reading order. */
export function roomOverlaps(rooms: readonly LayoutRoom[], places: RoomPlaces): RoomOverlap[] {
  const numberOf = new Map(rooms.map((room) => [room.id, room.number]));
  const floors = new Map<string, Array<{ id: string } & Place>>();
  for (const room of rooms) {
    const place = places.get(room.id);
    if (place) floors.set(room.floorKey, [...(floors.get(room.floorKey) ?? []), { id: room.id, ...place }]);
  }
  return [...floors.values()].flatMap((onFloor) =>
    overlappingPairs(onFloor).map(([first, second]): RoomOverlap => ({ ids: [first, second], numbers: [numberOf.get(first) ?? first, numberOf.get(second) ?? second] })),
  );
}

/** The ids of the rooms that sit on another, for the canvas to mark. */
export function overlappingIds(overlaps: readonly RoomOverlap[]): Set<string> {
  return new Set(overlaps.flatMap((pair) => pair.ids));
}

/** What a save sends: every room changed since the last save, and every room that has no saved place yet at the place it is drawn (the first save fixes them). */
export function layoutBody(locationId: string, rooms: readonly LayoutRoom[], places: RoomPlaces, draft: RoomPlaces) {
  const sent = rooms.filter((room) => draft.has(room.id) || room.place === null);
  return {
    locationId,
    rooms: sent.flatMap((room) => {
      const place = places.get(room.id);
      return place ? [{ id: room.id, place: { x: place.x, y: place.y, width: place.width, height: place.height } }] : [];
    }),
  };
}

/** The rooms with no saved place: they stand where the automatic layout put them until a save fixes them. */
export function unplacedRooms(rooms: readonly LayoutRoom[]): LayoutRoom[] {
  return rooms.filter((room) => room.place === null);
}

/**
 * "Arrange automatically" for one floor: the floor's rooms in their order along the corridors, from its top left corner. `moves` counts
 * the rooms that have a place of their own now (saved, or set by hand since) that this would move: the editor asks first when it is not 0.
 */
export function arrangedFloor(onFloor: readonly LayoutRoom[], places: RoomPlaces, draft: RoomPlaces): { arranged: Map<string, Place>; moves: number } {
  const arranged = automaticPlaces(onFloor.map((room) => room.id));
  const moves = onFloor.filter((room) => {
    const now = places.get(room.id);
    const next = arranged.get(room.id);
    return (room.place !== null || draft.has(room.id)) && now !== undefined && next !== undefined && !samePlace(now, next);
  }).length;
  return { arranged, moves };
}

/** The draft after arranging a floor: each of its rooms at its automatic place. */
export function draftArranged(draft: RoomPlaces, base: RoomPlaces, arranged: RoomPlaces): Map<string, Place> {
  let next = new Map(draft);
  for (const [id, place] of arranged) next = draftWith(next, base, id, place);
  return next;
}
