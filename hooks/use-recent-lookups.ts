"use client";

import { useCallback, useEffect, useState } from "react";

const KEEP = 5;

function read(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string").slice(0, KEEP) : [];
  } catch {
    return [];
  }
}

/**
 * The last five things looked up on a page that shows nothing until someone types (POS-107 S7: weigh slips, serial numbers have
 * no list to read), kept on this device alone. `remember` puts one first and drops its older copy; a browser that keeps nothing
 * (a private window, blocked storage) just shows no recent list.
 */
export function useRecentLookups(key: string) {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => setRecent(read(key)), [key]);
  const remember = useCallback(
    (value: string) => {
      const next = [value, ...read(key).filter((entry) => entry !== value)].slice(0, KEEP);
      setRecent(next);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Nothing kept: the list shows for this visit only.
      }
    },
    [key],
  );
  return { recent, remember };
}
