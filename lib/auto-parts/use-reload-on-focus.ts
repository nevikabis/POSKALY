"use client";

import { useEffect, useRef } from "react";

/**
 * Reads a page's records again when the person comes back to its tab (POS-107 S1), in the place of a "Refresh" button.
 *
 * `useReloadOnFocus(load)`
 */
export function useReloadOnFocus(load: () => unknown): void {
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  }, [load]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void latest.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
}
