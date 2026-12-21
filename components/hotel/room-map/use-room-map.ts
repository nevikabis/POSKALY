"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { hGet } from "@/lib/hotel/hotel-api";
import type { RoomMap } from "@/lib/hotel/room-map-view";

const REFRESH_MS = 30_000;

/**
 * D-820: the branch's room map kept current: read at once, every 30 seconds while the page is seen, when it is seen again, and after
 * an action (`refresh`). An answer to an older question (the branch was changed, a newer read is under way) is dropped. A read that
 * fails keeps the last map: `error` says the rooms shown may have changed since.
 */
export function useRoomMap(branchId: string) {
  const [answer, setAnswer] = useState<RoomMap | null>(null);
  const [error, setError] = useState<unknown>(null);
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    if (!branchId) return;
    const ask = ++asked.current;
    try {
      const read = await hGet<RoomMap>("/room-map", { locationId: branchId });
      if (ask !== asked.current) return;
      setAnswer(read);
      setError(null);
    } catch (failure) {
      if (ask === asked.current) setError(failure);
    }
  }, [branchId]);

  useEffect(() => {
    const whenSeen = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    void refresh();
    const timer = window.setInterval(whenSeen, REFRESH_MS);
    window.addEventListener("focus", whenSeen);
    document.addEventListener("visibilitychange", whenSeen);
    return () => {
      asked.current += 1;
      window.clearInterval(timer);
      window.removeEventListener("focus", whenSeen);
      document.removeEventListener("visibilitychange", whenSeen);
    };
  }, [refresh]);

  // Another branch's rooms are never shown under this one's name.
  const map = answer && answer.locationId === branchId ? answer : null;
  return { map, error, refresh };
}
