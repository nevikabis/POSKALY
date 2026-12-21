"use client";

import { useEffect, type RefObject } from "react";

/** What marks the chosen tab: Radix's `data-state`, a link's `aria-current`, the table toolbar's `data-active`. */
const CHOSEN = '[data-state="active"], [aria-current="page"], [data-active="true"]';

/**
 * A tab row that is one line scrolled sideways (POS-107: on a phone the tabs no longer wrap) keeps the chosen tab in sight: on
 * the first paint, and each time the choice changes (the marks above change on the row's own children, so a row whose parent
 * does not re-render is seen too). Only the row is scrolled, never the page. A row that fits does not move.
 */
export function useChosenTabInView(row: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const list = row.current;
    if (!list) return;
    const bring = () => {
      const tab = list.querySelector<HTMLElement>(CHOSEN);
      if (!tab || list.scrollWidth <= list.clientWidth) return;
      const edge = 16;
      const box = list.getBoundingClientRect();
      const at = tab.getBoundingClientRect();
      if (at.left < box.left + edge) list.scrollLeft += at.left - box.left - edge;
      else if (at.right > box.right - edge) list.scrollLeft += at.right - box.right + edge;
    };
    bring();
    const watch = new MutationObserver(bring);
    watch.observe(list, { subtree: true, attributes: true, attributeFilter: ["data-state", "aria-current", "data-active"] });
    return () => watch.disconnect();
  }, [row]);
}
