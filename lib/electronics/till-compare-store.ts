"use client";

import { useSyncExternalStore } from "react";

/**
 * BT E2 Electronics (D-749): the till's Compare state shared by its toolbar button and its dialog (two components the till
 * mounts apart): whether Specifications is on for this shop (read once per till session; null: not read yet) and whether
 * the dialog is open.
 */
export interface TillCompareState {
  on: boolean | null;
  open: boolean;
}

let state: TillCompareState = { on: null, open: false };
const listeners = new Set<() => void>();

export function tillCompareState(): TillCompareState {
  return state;
}

export function setTillCompareState(patch: Partial<TillCompareState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTillCompareState(): TillCompareState {
  return useSyncExternalStore(subscribe, tillCompareState, tillCompareState);
}
