"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hGet, hPut } from "@/lib/hotel/hotel-api";
import { basePlaces, draftArranged, draftWith, layoutBody, overlappingIds, placesWithDraft, roomOverlaps, unplacedRooms, type LayoutRoom } from "@/lib/hotel/room-layout";
import type { RoomMap } from "@/lib/hotel/room-map-view";
import type { Place } from "@/lib/layout-plan/geometry";

/**
 * D-820: the layout editor's state: the branch's rooms as the API has them, and what the person changed since (`draft`, only
 * what differs from where the room stood). Nothing is sent until `save`; its answer is the map as saved, which becomes the new start.
 * Read once (an editor is not refreshed under the person's hands); `reload` reads again.
 */
export function useRoomLayout(branchId: string) {
  const [map, setMap] = useState<RoomMap | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<ReadonlyMap<string, Place>>(new Map());
  const [saving, setSaving] = useState(false);
  const asked = useRef(0);

  const reload = useCallback(async () => {
    if (!branchId) return;
    const ask = ++asked.current;
    setError(null);
    try {
      const read = await hGet<RoomMap>("/room-map", { locationId: branchId });
      if (ask !== asked.current) return;
      setMap(read);
      setDraft(new Map());
    } catch (failure) {
      if (ask === asked.current) setError(failure);
    }
  }, [branchId]);
  useEffect(() => {
    void reload();
    return () => {
      asked.current += 1;
    };
  }, [reload]);

  const current = map && map.locationId === branchId ? map : null;
  const rooms = useMemo<LayoutRoom[]>(() => (current?.rooms ?? []).map(({ id, number, floorKey, roomType, place }) => ({ id, number, floorKey, roomType: { name: roomType.name }, place })), [current]);
  const base = useMemo(() => basePlaces(rooms), [rooms]);
  const places = useMemo(() => placesWithDraft(base, draft), [base, draft]);
  const overlaps = useMemo(() => roomOverlaps(rooms, places), [rooms, places]);
  const overlapIds = useMemo(() => overlappingIds(overlaps), [overlaps]);
  const unplaced = useMemo(() => unplacedRooms(rooms), [rooms]);

  const move = useCallback((id: string, place: Place) => setDraft((was) => draftWith(was, base, id, place)), [base]);
  const arrange = useCallback((arranged: ReadonlyMap<string, Place>) => setDraft((was) => draftArranged(was, base, arranged)), [base]);
  const undo = useCallback(() => setDraft(new Map()), []);

  /** Sends what changed and every room still without a place; throws the API's refusal. */
  const save = useCallback(async () => {
    if (!current || saving) return;
    setSaving(true);
    try {
      const saved = await hPut<RoomMap>("/room-map/layout", layoutBody(branchId, rooms, places, draft));
      setMap(saved);
      setDraft(new Map());
    } finally {
      setSaving(false);
    }
  }, [current, saving, branchId, rooms, places, draft]);

  return { map: current, error, reload, rooms, places, base, draft, overlaps, overlapIds, unplaced, saving, move, arrange, undo, save };
}
