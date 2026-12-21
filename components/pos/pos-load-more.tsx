"use client";

import * as React from "react";

interface POSLoadMoreProps {
  /** Whether the list may hold more past what is shown. */
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
  /** Changes whenever a page lands, so a mark still in view asks again (a page the stock filter emptied). */
  pageKey: number;
}

/**
 * The end of the till's product list (grid, Counter, Aisle), unseen: a mark
 * reaching about a screen and a half up from the last row. Once it scrolls
 * into view the terminal loads the next page, so the products are already
 * there when the cashier gets to them and a catalogue of thousands arrives as
 * it is scrolled, never all at once. No spinner, no "Loading".
 */
export function POSLoadMore({ hasMore, loading, onLoadMore, pageKey }: POSLoadMoreProps) {
  const markRef = React.useRef<HTMLDivElement>(null);
  const loadRef = React.useRef(onLoadMore);
  React.useEffect(() => {
    loadRef.current = onLoadMore;
  }, [onLoadMore]);

  React.useEffect(() => {
    const mark = markRef.current;
    if (!mark || !hasMore || loading) return;
    // A fresh observer reports the mark's place at once: still in view after a page landed means ask again.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadRef.current();
    });
    observer.observe(mark);
    return () => observer.disconnect();
  }, [hasMore, loading, pageKey]);

  if (!hasMore) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none relative h-px">
      <div ref={markRef} className="absolute bottom-0 start-0 h-[150vh] w-px" />
    </div>
  );
}
