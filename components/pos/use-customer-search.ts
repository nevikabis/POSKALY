"use client";

import * as React from "react";
import { toTillCustomer } from "@/lib/pos/till-customer";
import type { POSCustomer } from "@/lib/pos/pos-types";

/** Typing pauses this long before the till asks the server. */
const SEARCH_DELAY_MS = 300;

/**
 * The customers a typed text finds: the server while it answers, the snapshot's recent customers offline or when it does not
 * (two characters or more, after a short pause). One search for the counter's customer row and a restaurant tab's dialog.
 */
export function useCustomerSearch({
  query,
  isOffline = false,
  offlineCustomers,
  reportReachable,
  reportUnreachable,
}: {
  query: string;
  isOffline?: boolean;
  offlineCustomers?: readonly POSCustomer[] | null;
  reportReachable?: () => void;
  reportUnreachable?: () => void;
}): POSCustomer[] {
  const [results, setResults] = React.useState<POSCustomer[]>([]);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // The callbacks may be new on every render; the search reads the latest without searching again.
  const reachable = React.useRef({ reportReachable, reportUnreachable });
  // Before the search's effect below, so a search started by this render reads this render's callbacks.
  React.useEffect(() => {
    reachable.current = { reportReachable, reportUnreachable };
  });

  // The server while it answers, the snapshot's recent customers otherwise.
  React.useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const needle = query.trim().toLowerCase();
    if (needle.length < 2) {
      setResults([]);
      return;
    }
    const local = () => (offlineCustomers ?? []).filter((row) => row.name.toLowerCase().includes(needle) || row.phone?.includes(needle) || row.email?.toLowerCase().includes(needle)).slice(0, 20);
    if (isOffline) {
      setResults(local());
      return;
    }
    let live = true;
    timer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/customers/search?q=${encodeURIComponent(query.trim())}`);
        const json = (await res.json()) as { success?: boolean; data: { customers: unknown[] } };
        if (res.status !== 401 && res.status !== 403) reachable.current.reportReachable?.();
        // A refusal or an error answer leaves no earlier matches on screen for a text they were not found for.
        if (live) setResults(json.success ? (json.data.customers as Parameters<typeof toTillCustomer>[0][]).map(toTillCustomer) : []);
      } catch {
        reachable.current.reportUnreachable?.();
        if (live) setResults(local());
      }
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [query, isOffline, offlineCustomers]);

  return results;
}
