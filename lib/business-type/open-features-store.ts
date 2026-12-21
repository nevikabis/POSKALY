"use client";

import { useSyncExternalStore } from "react";

/**
 * BT port wave 2: the business-type features open for the shop (`hasFeature`), as a page that renders
 * `<OpenFeatures>` hands them to the browser (the till). The shell shim (components/shell/shell-provider.tsx)
 * adds them to `features`, as posmic's shell carried the tenant's features.
 */
let open: readonly string[] = [];
const listeners = new Set<() => void>();

export function setOpenFeatures(keys: readonly string[]): void {
  if (keys.length === open.length && keys.every((key, index) => key === open[index])) return;
  open = [...keys];
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOpenFeatures(): readonly string[] {
  return useSyncExternalStore(subscribe, () => open, () => open);
}
