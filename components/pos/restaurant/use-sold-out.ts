"use client";

import { useEffect, useMemo, useState } from "react";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import { NO_SOLD_OUT, soldOutIndex, type SoldOutIndex, type SoldOutMark } from "@/lib/restaurant/sold-out-index";

/** How often a till asks again while it is shown: a mark is made at the pass a few times a day. */
const SOLD_OUT_READ_MS = 30_000;

type StoredMark = SoldOutMark & { until: string };

const storeKey = (branchId: string) => `pos:sold-out:${branchId}`;

/** The marks this device last read for the branch, those whose day has not ended: what an offline till still knows. */
function readStored(branchId: string, now: number): StoredMark[] {
  try {
    const raw = window.localStorage.getItem(storeKey(branchId));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return list.filter((mark): mark is StoredMark => typeof mark?.productId === "string" && typeof mark?.until === "string" && Date.parse(mark.until) > now);
  } catch {
    return [];
  }
}

function writeStored(branchId: string, marks: readonly StoredMark[]): void {
  try {
    window.localStorage.setItem(storeKey(branchId), JSON.stringify(marks));
  } catch {
    // No storage (a private window): the till still holds the marks while it is open.
  }
}

/**
 * W5-T1: the items the kitchen marked sold out at the till's branch (`GET /api/restaurant/kitchen/sold-out`), so the counter
 * and a table's order refuse them as they are added. Read while the restaurant is on and the till is online: at once, when the
 * till is shown again, and every 30 s. Offline, the marks last read on this device stand until their day ends; the server is
 * the authority for an online sale, and never refuses an offline one already taken.
 */
export function useSoldOut(branchId: string | null, options: { enabled: boolean; offline: boolean }): SoldOutIndex {
  const { enabled, offline } = options;
  const [marks, setMarks] = useState<StoredMark[]>([]);

  useEffect(() => {
    if (!enabled || !branchId) {
      setMarks([]);
      return;
    }
    setMarks(readStored(branchId, Date.now()));
    if (offline) return;
    let stopped = false;
    let inFlight: AbortController | null = null;
    const read = async () => {
      if (stopped || document.visibilityState === "hidden") return;
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      try {
        const page = await restaurantApi.soldOut(branchId, controller.signal);
        if (stopped || controller.signal.aborted) return;
        const next = page.items.map((item) => ({ productId: item.productId, variantId: item.variantId, name: item.name, until: item.until }));
        setMarks(next);
        writeStored(branchId, next);
      } catch {
        // Unreachable or refused: the marks last read stand; the server still refuses a sold-out item on an online sale.
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), SOLD_OUT_READ_MS);
    const onShown = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", onShown);
    return () => {
      stopped = true;
      inFlight?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onShown);
    };
  }, [branchId, enabled, offline]);

  return useMemo(() => (marks.length > 0 ? soldOutIndex(marks) : NO_SOLD_OUT), [marks]);
}
