"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";

/**
 * POS-147: a page that opens its form from the address (`?new=…`, the Create menu). `open` gets the value once `ready`
 * (the page has read what the form needs); the parameter then leaves the address, so the same choice opens it again.
 */
export function useOpenByAddress(open: (what: string) => void, ready = true): void {
  const what = useSearchParams()?.get("new") ?? null;
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    if (what === null || !ready) return;
    latest.current(what);
    const url = new URL(window.location.href);
    url.searchParams.delete("new");
    window.history.replaceState(window.history.state, "", url);
  }, [what, ready]);
}
