"use client";

import * as React from "react";

/**
 * The till's time clock, as the rest of the till reaches it
 * (docs/HRM_PLAN.md §4.3): whether it is on here (HR switched on, the till's
 * `POSSettings.timeClock`), and its panel opened from the cart's button, the
 * shift gate's reminder or the cashier switch's. The extension's host keeps
 * the first up to date and renders the panel.
 */

interface TimeClockStore {
  enabled: boolean;
  registerId: string | null;
  /** The panel is open, at this person when one is named. */
  open: { employeeId: string | null } | null;
}

let store: TimeClockStore = { enabled: false, registerId: null, open: null };
const listeners = new Set<() => void>();

function set(next: Partial<TimeClockStore>) {
  store = { ...store, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getStore = () => store;
const SERVER_STORE: TimeClockStore = { enabled: false, registerId: null, open: null };
const getServerStore = () => SERVER_STORE;

/** The host says whether the clock is on at this till. */
export function configureTimeClock(enabled: boolean, registerId: string | null) {
  if (store.enabled === enabled && store.registerId === registerId) return;
  set({ enabled, registerId, ...(enabled ? {} : { open: null }) });
}

/** Opens the panel, at one person when named. Does nothing while the clock is off here. */
export function openTimeClock(employeeId: string | null = null) {
  if (!store.enabled) return;
  set({ open: { employeeId } });
}

export function closeTimeClock() {
  set({ open: null });
}

export function useTimeClockStore(): TimeClockStore {
  return React.useSyncExternalStore(subscribe, getStore, getServerStore);
}

/** Whether the clock is on at this till right now (outside React). */
export function timeClockEnabled(): { enabled: boolean; registerId: string | null } {
  return { enabled: store.enabled, registerId: store.registerId };
}
