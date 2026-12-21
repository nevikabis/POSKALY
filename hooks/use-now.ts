"use client";

import { useEffect, useState } from "react";

/**
 * The time a screen reads "now" as: taken when it mounts and, with `everyMs`, again on that beat. React's render must be
 * pure (the react-hooks lint refuses `Date.now()` in it), so relative times and "in the last N hours" filters read this.
 */
export function useNow(everyMs?: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!everyMs) return;
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}
