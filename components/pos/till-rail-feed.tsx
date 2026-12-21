"use client";

import * as React from "react";
import type { POSCategory } from "@/lib/pos/pos-types";

/**
 * TILL (owner, 26 Nov): what a screen inside the restaurant's till gives the till's rail to list: a table's Add items
 * hands it its menu's categories, their counts and its own category filter, so the rail lists them as the Counter's
 * rail does (choosing in the rail is choosing in the screen's chip row). The workspace owns the rail and draws it from
 * the feed; with none (the floor, the grid, the list, Review), the rail is the slim one with the tools alone.
 */
export interface TillRailFeed {
  categories: POSCategory[];
  /** Items per category id; null when there is nothing to count. */
  counts: Map<string, number> | null;
  /** The chosen category's id, or "" for all. */
  selected: string;
  /** A category's id, or "" for all (the chosen one picked again). */
  onSelect: (categoryId: string) => void;
  /** The quick keys' star at the top of the rail, only when the till has favourites; its `value` is what `onSelect` is given. */
  favourites?: { value: string; label: string; count?: number };
}

const TillRailFeedContext = React.createContext<(feed: TillRailFeed | null) => void>(() => undefined);

export function TillRailFeedProvider({ onFeed, children }: { onFeed: (feed: TillRailFeed | null) => void; children: React.ReactNode }) {
  return <TillRailFeedContext.Provider value={onFeed}>{children}</TillRailFeedContext.Provider>;
}

/**
 * Hands the rail `feed` while the caller is mounted (its parts compared, so a new object with the same parts sends
 * nothing), and takes it back on unmount. Outside the workspace (tests, a screen on its own) it does nothing.
 */
export function useTillRailFeed(feed: TillRailFeed): void {
  const publish = React.useContext(TillRailFeedContext);
  const { categories, counts, selected, onSelect, favourites } = feed;
  const favouriteValue = favourites?.value;
  const favouriteLabel = favourites?.label;
  const favouriteCount = favourites?.count;
  React.useEffect(() => {
    publish({ categories, counts, selected, onSelect, favourites: favouriteValue === undefined ? undefined : { value: favouriteValue, label: favouriteLabel ?? "", count: favouriteCount } });
  }, [publish, categories, counts, selected, onSelect, favouriteValue, favouriteLabel, favouriteCount]);
  React.useEffect(() => () => publish(null), [publish]);
}
