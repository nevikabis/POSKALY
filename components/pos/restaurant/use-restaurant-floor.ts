"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeApiError } from "@/lib/api/client";
import { createFloorPoller, isSignedOutError, PollTimeoutError, readWithRetry, withTimeout, type FloorPoller } from "@/lib/pos/restaurant/floor-poll";
import { servingFloors, type FloorPlan, type RestaurantFloor, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";

/** The most pages of open tabs one read walks: a branch holds a few dozen at a time, so this is a bound, not a limit anyone meets. */
const MAX_TAB_PAGES = 5;
/** How long each table has been open, kept current. */
const CLOCK_MS = 30_000;

export interface RestaurantFloorOptions {
  branchId: string;
  /** Off (the till offline, the page at no branch): nothing is read and nothing polled. */
  enabled: boolean;
  /** What a refused first read says. */
  loadFailed: string;
  /** Each read of the open tabs (the till's chime for food ready, W5-T1). */
  onTabs?: (tabs: TabSummary[]) => void;
}

export interface RestaurantFloorState {
  plan: FloorPlan | null;
  /** The floors the till offers: switched-on tables of switched-on floors. */
  floors: RestaurantFloor[];
  tabs: TabSummary[];
  /** The first read's refusal, until a read succeeds. */
  loadError: string | null;
  /** The floor plan and the tabs were read. */
  ready: boolean;
  /** The clock the tiles' minutes are read against. */
  now: number;
  /** False after two polls in a row failed ("Not live", ui-spec S5), and once the person is signed out; true again with the next good read. */
  live: boolean;
  /** The server answered 401 or 403: the person is signed out (or may no longer read the floor); the polling has ended. */
  signedOut: boolean;
  /** Reads the floor again at once (after a write, or "Retry"). */
  load: () => Promise<void>;
}

/** Every open tab of the branch: the pages are read one after another until the last. */
async function readOpenTabs(branchId: string, signal: AbortSignal): Promise<TabSummary[]> {
  const tabs: TabSummary[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_TAB_PAGES; page += 1) {
    const read = await restaurantApi.openTabs(branchId, cursor, signal);
    tabs.push(...read.items);
    if (!read.nextCursor) break;
    cursor = read.nextCursor;
  }
  return tabs;
}

/**
 * RST6 (D-335), CG-TB (D-464): a branch's floor as the till and Restaurant → Tables read it: the floor plan and the open
 * tabs, kept current by asking the branch's change counter every 4 s (D6, ui-spec S5; `floor-poll.ts` holds the rhythm, the
 * timeout and the backing off). The counter is read before the data, so a change that lands while the data is read is seen by
 * the next poll; an answer of "unchanged" sets no state, so nothing is redrawn. The poll pauses while the tab is hidden and
 * asks at once when it is shown again. Posmic hears a stream (`openEventStream`); the poller here is the one seam for it.
 */
export function useRestaurantFloor(options: RestaurantFloorOptions): RestaurantFloorState {
  const { branchId, enabled, loadFailed } = options;
  const [plan, setPlan] = useState<FloorPlan | null>(null);
  const [tabs, setTabs] = useState<TabSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [live, setLive] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The caller's latest handler, so a new render of theirs neither reads again nor restarts the poll.
  const onTabs = useRef(options.onTabs);
  useEffect(() => {
    onTabs.current = options.onTabs;
  });
  const poller = useRef<FloorPoller | null>(null);
  // Out of order: a read that starts later is the newer one, and an older read that finishes after it is dropped. Leaving the page
  // (or the branch) counts as a newer read, so a screen that is gone is never set.
  const newest = useRef(0);

  /** Reads the counter, then the plan and the tabs; answers the counter value read first, or null when a newer read took its place. */
  // rst-t1: the first read and a reload asked for are tried again with backoff (`retry`); the poller's own reads are not (it asks again anyway).
  const read = useCallback(async (retry = false): Promise<number | null> => {
    const mine = ++newest.current;
    try {
      const run = async (signal: AbortSignal) => {
        const { seq } = await restaurantApi.changes(branchId, null, signal);
        const [floorPlan, openTabs] = await Promise.all([restaurantApi.tillFloorPlan(branchId, signal), readOpenTabs(branchId, signal)]);
        return { seq, floorPlan, openTabs };
      };
      const got = retry ? await readWithRetry(run, { isCurrent: () => mine === newest.current }) : await withTimeout(run);
      if (mine !== newest.current) return null;
      setPlan(got.floorPlan);
      setTabs(got.openTabs);
      setLoadError(null);
      setReady(true);
      onTabs.current?.(got.openTabs);
      return got.seq;
    } catch (error) {
      if (mine !== newest.current) return null;
      throw error;
    }
  }, [branchId]);

  /** A read that failed: said in the person's words; a refusal of the person (401, 403) also ends the polling's hope. */
  const failed = useCallback(
    (error: unknown) => {
      setLoadError(error instanceof PollTimeoutError ? loadFailed : describeApiError(error, loadFailed));
      if (isSignedOutError(error)) {
        setSignedOut(true);
        return true;
      }
      return false;
    },
    [loadFailed],
  );

  const load = useCallback(async () => {
    try {
      const seq = await read(true);
      if (seq !== null) poller.current?.noteSeq(seq);
    } catch (error) {
      failed(error);
    }
  }, [read, failed]);

  useEffect(() => {
    if (!enabled) return;
    setPlan(null);
    setTabs([]);
    setReady(false);
    setLive(true);
    setSignedOut(false);
    const next = createFloorPoller({
      readCounter: (since, signal) => restaurantApi.changes(branchId, since, signal),
      reload: () => read(),
      onLive: setLive,
      onSignedOut: () => setSignedOut(true),
    });
    poller.current = next;
    // A tab opened in the background waits to be shown: the visibility handler below starts the poll then.
    const begin = () => {
      if (document.visibilityState !== "hidden") next.start();
    };
    void read(true).then(
      (seq) => {
        if (seq !== null) next.noteSeq(seq);
        begin();
      },
      (error: unknown) => {
        // A first read that failed keeps asking: the next good poll finds the counter changed (no value yet) and reads.
        if (!failed(error)) begin();
      },
    );
    const onVisibility = () => (document.visibilityState === "hidden" ? next.pause() : next.resume());
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      next.stop();
      newest.current += 1;
      if (poller.current === next) poller.current = null;
    };
  }, [branchId, enabled, read, failed]);

  // How long each table has been open, kept current.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const floors = useMemo(() => servingFloors(plan), [plan]);
  return { plan, floors, tabs, loadError, ready, now, live: live && !signedOut, signedOut, load };
}
