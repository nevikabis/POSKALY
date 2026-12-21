"use client";

import { useEffect, useState } from "react";
import type { NavFeature } from "@/lib/navigation/nav";

/**
 * A settings save tells the shell when a part of the menu was switched on or
 * off (Settings → Accounting "Accountant tools in the menu", Settings → Gift
 * cards "Gift cards"), so the sidebar and the ⌘K search follow at once,
 * without a refresh that would reload the settings form under the person.
 * Each save speaks for its own part only; the others stay as they are.
 */
const EVENT = "posify:nav-features";

type NavFeatureChange = { feature: NavFeature; hidden: boolean };

export function announceHiddenNavFeature(feature: NavFeature, hidden: boolean): void {
  window.dispatchEvent(new CustomEvent<NavFeatureChange>(EVENT, { detail: { feature, hidden } }));
}

/** The parts of the menu switched off: what the server said, then what a save announced. */
export function useHiddenNavFeatures(initial: readonly NavFeature[]): readonly NavFeature[] {
  const [hidden, setHidden] = useState(initial);
  const [seen, setSeen] = useState(initial);
  // A new render from the server (a navigation) carries the stored value again.
  if (seen !== initial) {
    setSeen(initial);
    setHidden(initial);
  }
  useEffect(() => {
    const listener = (event: Event) => {
      const change = (event as CustomEvent<NavFeatureChange>).detail;
      if (!change) return;
      setHidden((current) => {
        const rest = current.filter((feature) => feature !== change.feature);
        return change.hidden ? [...rest, change.feature] : rest;
      });
    };
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
  }, []);
  return hidden;
}
