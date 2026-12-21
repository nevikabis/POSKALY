"use client";

import { useSyncExternalStore } from "react";

/** A media query as state, read live (D3: the panel, the top bar). Without `matchMedia` (jsdom) or before the first paint it reads `fallback`. */
export function useMedia(query: string, fallback: boolean): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : fallback),
    () => fallback,
  );
}
