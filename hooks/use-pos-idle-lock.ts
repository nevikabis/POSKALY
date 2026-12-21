"use client";

import * as React from "react";

/** The device remembers a locked till, so a reload opens on the lock too. */
export const POS_IDLE_LOCK_STORAGE_KEY = "posify:pos-idle-lock:v1";

// Where storage is blocked (private mode), the lock lives in memory: it still
// holds on this page, only a reload forgets it.
let memoryLock = false;
const listeners = new Set<() => void>();

function readLock(): boolean {
  try {
    return window.localStorage.getItem(POS_IDLE_LOCK_STORAGE_KEY) === "1";
  } catch {
    return memoryLock;
  }
}

function writeLock(locked: boolean) {
  memoryLock = locked;
  try {
    if (locked) window.localStorage.setItem(POS_IDLE_LOCK_STORAGE_KEY, "1");
    else window.localStorage.removeItem(POS_IDLE_LOCK_STORAGE_KEY);
  } catch {
    // Kept in memory above.
  }
  for (const listener of listeners) listener();
}

/** Another tab of the till locking or unlocking counts too. */
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * The idle lock (Settings → POS, D-E14): after `minutes` without a touch the
 * till asks for a PIN, and whoever types theirs gets it.
 *
 * The lock is more than the screen (RV): a colleague switched in with their
 * PIN is handed back on the server (`DELETE /api/pos/operator` clears the
 * 12-hour switch cookie), and the device remembers the lock, so reloading the
 * page neither skips it nor resumes as the colleague who walked away.
 *
 * Unlocking needs the server, so the lock is never armed offline.
 */
export function usePosIdleLock(params: { minutes: number; isOffline: boolean; switched: boolean }): {
  locked: boolean;
  unlock: () => void;
} {
  const { minutes, isOffline, switched } = params;
  const enabled = minutes > 0 && !isOffline;
  // The server renders the till unlocked; the device's lock applies once hydrated.
  const stored = React.useSyncExternalStore(subscribe, readLock, () => false);
  const switchedRef = React.useRef(switched);
  React.useEffect(() => {
    switchedRef.current = switched;
  }, [switched]);

  React.useEffect(() => {
    if (!enabled || stored) return;
    const lock = () => {
      writeLock(true);
      if (switchedRef.current) {
        void fetch("/api/pos/operator", { method: "DELETE" }).catch(() => undefined);
      }
    };
    let timer = window.setTimeout(lock, minutes * 60_000);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(lock, minutes * 60_000);
    };
    const events = ["pointerdown", "keydown", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, reset, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, reset);
    };
  }, [enabled, stored, minutes]);

  const unlock = React.useCallback(() => writeLock(false), []);

  return { locked: enabled && stored, unlock };
}
