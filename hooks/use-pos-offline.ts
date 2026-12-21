"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { POSCategory, POSProduct } from "@/lib/pos/pos-types";
import type { POSSnapshot } from "@/lib/pos/pos-snapshot";
import {
  enqueueOutbox,
  listAllQueued,
  offlineScope,
  readCatalogSnapshot,
  readMetaSnapshot,
  removeQueued,
  saveCatalogSnapshot,
  saveMetaSnapshot,
  type OfflineSaleEntry,
  type OutboxEntry,
} from "@/lib/pos/offline-db";
import { requeue, syncOutbox, type SyncSummary } from "@/lib/pos/offline-sync";
import { rememberOfflinePass } from "@/lib/pos/offline-pass-store";
import { markPOSAuthenticated, readPOSOfflineSession, type POSOfflineSessionState } from "@/lib/pos/offline-session";
import { useBrowserOnline, useHydrated } from "@/hooks/use-client-value";
import { warmPosShell } from "@/lib/pwa/pwa";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";

/**
 * Keeps the register sellable through a network outage (main-app's
 * use-pos-offline, re-homed on the register and D-E13's snapshot).
 *
 * Reachability is decided by EVIDENCE, never by `navigator.onLine`: a request
 * that succeeded, or one that failed to arrive. This hook's own snapshot pull
 * is one source; the terminal's requests are the other (`reportReachable` /
 * `reportUnreachable`), because in the outage this is written for — the
 * shop's router up, the line to the ISP down — the only request that ever
 * fails is the one the cashier just made. The browser's flag only shapes the
 * UI.
 *
 * The lock engages only after a real authenticated request was tried and
 * failed while the stored stamp is stale (`offline-session.ts`).
 */

export interface POSOfflineState {
  isOffline: boolean;
  offlineProducts: POSProduct[];
  offlineCategories: POSCategory[];
  /** The rest of the snapshot (tax tables, settings, customers, quick keys), as last pulled. */
  snapshot: POSSnapshot | null;
  snapshotAt: string | null;
  /** Every queued write of this device, every register; the drain sends them all. */
  queued: OutboxEntry[];
  /** The queued sales alone (the banner and the review dialog). */
  queuedSales: OfflineSaleEntry[];
  session: POSOfflineSessionState;
  isLocked: boolean;
  sessionExpired: boolean;
  /** Queue a write; throws if this browser cannot store it. */
  queue: (entry: OutboxEntry) => Promise<void>;
  sync: () => Promise<SyncSummary | null>;
  isSyncing: boolean;
  /** Server numbers learnt at the last drain, by client key. */
  syncedNumbers: Record<string, string>;
  reportUnreachable: () => void;
  reportReachable: () => void;
  retry: (clientRequestId: string) => Promise<void>;
  discard: (clientRequestId: string) => Promise<void>;
  refreshQueue: () => Promise<void>;
}

interface UsePOSOfflineOptions {
  registerId: string | null;
  initialProducts: POSProduct[];
  initialCategories: POSCategory[];
  initialSnapshot: POSSnapshot | null;
  probeRetryMs?: number;
  snapshotRefreshMs?: number;
  sessionWindowMs?: number;
  throttleRetryMs?: number;
}

const PROBE_RETRY_MS = 30_000;
const SNAPSHOT_REFRESH_MS = 15 * 60_000;
const REFRESH_CHECK_MS = 60_000;
const THROTTLE_RETRY_MS = 60_000;

type AuthProbe = "pending" | "ok" | "failed" | "unauthenticated";

type Pull = { ok: true; snapshot: POSSnapshot; products: POSProduct[]; categories: POSCategory[] } | { ok: false; status?: number };

/** Only a 401 is "signed out"; a 403 reached a signed-in server that refused this register. */
function isSessionRefusal(status: number | undefined): boolean {
  return status === 401;
}

/** Pulls the meta snapshot and pages the full catalogue. */
async function pullSnapshot(registerId: string, signal: AbortSignal): Promise<Pull> {
  const metaResponse = await fetch(`/api/pos/snapshot?registerId=${encodeURIComponent(registerId)}`, { signal, cache: "no-store" });
  if (!metaResponse.ok) return { ok: false, status: metaResponse.status };
  const meta = await metaResponse.json();
  if (!meta?.success) return { ok: false, status: metaResponse.status };

  const products: POSProduct[] = [];
  let categories: POSCategory[] = [];
  // CRM 2 P39: the automatic offers ride on the first page; kept with the snapshot.
  let promotions: POSSnapshot["promotions"] = null;
  let cursor: string | undefined;
  // Bounded: 40 × 500 covers 20k products.
  for (let page = 0; page < 40; page += 1) {
    const params = new URLSearchParams({ registerId });
    if (cursor) params.set("cursor", cursor);
    const response = await fetch(`/api/pos/offline-catalog?${params.toString()}`, { signal, cache: "no-store" });
    if (!response.ok) return { ok: false, status: response.status };
    const json = await response.json();
    if (!json?.success) return { ok: false, status: response.status };
    products.push(...(json.data.products || []));
    if (page === 0) categories = json.data.categories || [];
    if (page === 0) promotions = json.data.promotions ?? null;
    cursor = json.data.nextCursor;
    if (!cursor) break;
  }
  return { ok: true, snapshot: promotions ? { ...(meta.data as POSSnapshot), promotions } : (meta.data as POSSnapshot), products, categories };
}

export function usePOSOffline({
  registerId,
  initialProducts,
  initialCategories,
  initialSnapshot,
  probeRetryMs = PROBE_RETRY_MS,
  snapshotRefreshMs = SNAPSHOT_REFRESH_MS,
  sessionWindowMs,
  throttleRetryMs = THROTTLE_RETRY_MS,
}: UsePOSOfflineOptions): POSOfflineState {
  const scope = offlineScope(registerId);
  const browserOffline = !useBrowserOnline();
  const [offlineProducts, setOfflineProducts] = useState<POSProduct[]>(initialProducts);
  const [offlineCategories, setOfflineCategories] = useState<POSCategory[]>(initialCategories);
  const [snapshot, setSnapshot] = useState<POSSnapshot | null>(initialSnapshot);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(initialSnapshot?.savedAt ?? null);
  const [queued, setQueued] = useState<OutboxEntry[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncedNumbers, setSyncedNumbers] = useState<Record<string, string>>({});
  const [session, setSession] = useState<POSOfflineSessionState>({ allowed: true, remainingMs: 0, lastAuthenticatedAt: null });
  const [authProbe, setAuthProbe] = useState<AuthProbe>("pending");
  const [probeAttempt, setProbeAttempt] = useState(0);
  const lastPullAtRef = useRef(0);
  const syncingRef = useRef(false);
  const [drainThrottled, setDrainThrottled] = useState(false);

  const refreshQueue = useCallback(
    () =>
      listAllQueued().then(
        (rows) => setQueued(rows),
        () => {
          // No IndexedDB: no queue to show; the sale path refuses where it matters.
        },
      ),
    [],
  );

  const runSync = useCallback((): Promise<SyncSummary | null> => {
    if (syncingRef.current) return Promise.resolve(null);
    syncingRef.current = true;
    return syncOutbox()
      .then(async (summary) => {
        if (summary.stoppedUnauthenticated) setAuthProbe("unauthenticated");
        if (summary.halted === "offline") setAuthProbe("failed");
        if (summary.halted === "throttled") setDrainThrottled(true);
        if (Object.keys(summary.numbers).length) setSyncedNumbers((prev) => ({ ...prev, ...summary.numbers }));
        await refreshQueue();
        return summary;
      })
      .catch(() => null)
      .finally(() => {
        syncingRef.current = false;
        setIsSyncing(false);
      });
  }, [refreshQueue]);

  // The link is back: let the next pull decide whether the server is.
  useEffect(() => {
    const goOnline = () => setAuthProbe("pending");
    window.addEventListener("online", goOnline);
    return () => window.removeEventListener("online", goOnline);
  }, []);

  // Load whatever the last shift stored, so a terminal that opens straight into an outage has a catalogue.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [catalog, meta] = await Promise.all([readCatalogSnapshot(scope), readMetaSnapshot(scope)]);
        if (cancelled) return;
        if (catalog) {
          setOfflineProducts(catalog.products);
          setOfflineCategories(catalog.categories);
          setSnapshotAt(catalog.savedAt);
        }
        if (meta) setSnapshot(meta.data as unknown as POSSnapshot);
      } catch {
        // Falls back to the server-rendered page.
      }
    })();
    void refreshQueue();
    return () => {
      cancelled = true;
    };
  }, [scope, refreshQueue]);

  const hydrated = useHydrated();
  useApplyOnChange([scope, hydrated, sessionWindowMs], () => {
    if (hydrated) setSession(readPOSOfflineSession(scope, sessionWindowMs));
  });
  useEffect(() => {
    const timer = window.setInterval(() => setSession(readPOSOfflineSession(scope, sessionWindowMs)), 60_000);
    return () => window.clearInterval(timer);
  }, [scope, sessionWindowMs]);

  // Pull the snapshot: on mount, on every reconnect, after a failed probe, on the refresh timer.
  useEffect(() => {
    if (!registerId) return;
    const controller = new AbortController();
    lastPullAtRef.current = Date.now();
    void (async () => {
      try {
        const pulled = await pullSnapshot(registerId, controller.signal);
        if (controller.signal.aborted) return;
        if (!pulled.ok && pulled.status === 429) {
          // Reached and signed in, but asked to wait: not "offline".
          markPOSAuthenticated(scope);
          setSession(readPOSOfflineSession(scope, sessionWindowMs));
          lastPullAtRef.current = Date.now() - snapshotRefreshMs + throttleRetryMs;
          setAuthProbe("ok");
          return;
        }
        if (!pulled.ok) {
          if (pulled.status === 403) {
            // Reached and signed in, but this register is refused: not offline, no snapshot.
            markPOSAuthenticated(scope);
            setSession(readPOSOfflineSession(scope, sessionWindowMs));
            setAuthProbe("ok");
            return;
          }
          setAuthProbe(isSessionRefusal(pulled.status) ? "unauthenticated" : "failed");
          return;
        }
        setAuthProbe("ok");
        markPOSAuthenticated(scope);
        setSession(readPOSOfflineSession(scope, sessionWindowMs));
        rememberOfflinePass(registerId, pulled.snapshot.offlinePass);
        const savedAt = new Date().toISOString();
        setOfflineProducts(pulled.products);
        setOfflineCategories(pulled.categories);
        setSnapshot(pulled.snapshot);
        setSnapshotAt(savedAt);
        await Promise.all([
          saveCatalogSnapshot({ scope, products: pulled.products, categories: pulled.categories, savedAt }),
          saveMetaSnapshot({ scope, savedAt, data: pulled.snapshot as unknown as Record<string, unknown> }),
        ]);
        // The page itself, for a reload while the network is down.
        warmPosShell(window.location.pathname);
        void runSync();
      } catch {
        if (!controller.signal.aborted) setAuthProbe("failed");
      }
    })();
    return () => controller.abort();
  }, [browserOffline, registerId, scope, probeAttempt, runSync, sessionWindowMs, snapshotRefreshMs, throttleRetryMs]);

  // Re-probe after a failure: nothing else would, in the router-up outage.
  useEffect(() => {
    if (authProbe !== "failed" && authProbe !== "unauthenticated") return;
    const timer = window.setTimeout(() => setProbeAttempt((n) => n + 1), probeRetryMs);
    return () => window.clearTimeout(timer);
  }, [authProbe, probeAttempt, probeRetryMs]);

  // Keep the snapshot and the stamp fresh while online.
  useEffect(() => {
    if (authProbe !== "ok") return;
    const refreshIfStale = () => {
      if (document.hidden) return;
      if (Date.now() - lastPullAtRef.current < snapshotRefreshMs) return;
      setProbeAttempt((n) => n + 1);
    };
    const timer = window.setInterval(refreshIfStale, Math.min(REFRESH_CHECK_MS, snapshotRefreshMs));
    document.addEventListener("visibilitychange", refreshIfStale);
    window.addEventListener("focus", refreshIfStale);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfStale);
      window.removeEventListener("focus", refreshIfStale);
    };
  }, [authProbe, snapshotRefreshMs]);

  // A drain the server throttled is tried again once, after a pause.
  useEffect(() => {
    if (!drainThrottled || authProbe !== "ok") return;
    const timer = window.setTimeout(() => {
      setDrainThrottled(false);
      void runSync();
    }, throttleRetryMs);
    return () => window.clearTimeout(timer);
  }, [authProbe, drainThrottled, runSync, throttleRetryMs]);

  const sync = useCallback(() => {
    if (syncingRef.current) return Promise.resolve(null);
    setIsSyncing(true);
    return runSync();
  }, [runSync]);

  // Drain whenever the server becomes reachable; keyed on the probe, never on navigator.onLine.
  useApplyOnChange([authProbe], () => {
    if (authProbe === "ok") setIsSyncing(true);
  });
  useEffect(() => {
    if (authProbe !== "ok") return;
    void runSync();
  }, [authProbe, runSync]);

  const reportUnreachable = useCallback(() => setAuthProbe("failed"), []);
  const reportReachable = useCallback(() => {
    markPOSAuthenticated(scope);
    setSession(readPOSOfflineSession(scope, sessionWindowMs));
    setAuthProbe("ok");
  }, [scope, sessionWindowMs]);

  const queue = useCallback(
    async (entry: OutboxEntry) => {
      await enqueueOutbox(entry);
      await refreshQueue();
      // Queued because a write could not be sent: that IS the register being unreachable.
      setAuthProbe("failed");
    },
    [refreshQueue],
  );

  const retry = useCallback(
    async (clientRequestId: string) => {
      await requeue(clientRequestId);
      await refreshQueue();
      await sync();
    },
    [refreshQueue, sync],
  );

  const discard = useCallback(
    async (clientRequestId: string) => {
      await removeQueued(clientRequestId);
      await refreshQueue();
    },
    [refreshQueue],
  );

  return {
    // Evidence only: a failed probe or a write that could not be sent. The browser's own flag
    // (`browserOffline`) re-arms the probe but never decides this.
    isOffline: authProbe === "failed",
    offlineProducts,
    offlineCategories,
    snapshot,
    snapshotAt,
    queued,
    queuedSales: queued.filter((entry): entry is OfflineSaleEntry => entry.kind === "sale"),
    session,
    isLocked: authProbe === "failed" && !session.allowed,
    sessionExpired: authProbe === "unauthenticated",
    queue,
    sync,
    isSyncing,
    syncedNumbers,
    reportUnreachable,
    reportReachable,
    retry,
    discard,
    refreshQueue,
  };
}
