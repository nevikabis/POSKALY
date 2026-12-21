"use client";

import { useCallback, useLayoutEffect, useState } from "react";

/** The breath kept between what scrolls and a button floating over it (on the spacing scale). */
const BREATH = 16;

/**
 * QA round 2 (DC-11): how far the end of a scrolled list stands clear of a button that floats over its bottom corner: the button's own
 * height and the offset it floats at (the host's bottom edge less the button's top edge, both as the browser lays them out) and a breath.
 */
export function clearanceFor(hostBottom: number, buttonTop: number): number {
  return Math.max(0, Math.ceil(hostBottom - buttonTop)) + BREATH;
}

/**
 * The clearance a canvas keeps under its last row for the floating button `attach` is given to (as its ref) (undefined until it is measured, or while there
 * is no button): read from the button where it is drawn and read again when it or the canvas changes size, so no number is kept for it.
 * The button's offset parent is the host it floats over.
 */
export function useFloatingClearance(): [attach: (node: HTMLElement | null) => void, clearance: number | undefined] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [clearance, setClearance] = useState<number | undefined>(undefined);
  const attach = useCallback((next: HTMLElement | null) => setNode(next), []);
  useLayoutEffect(() => {
    if (!node) {
      setClearance(undefined);
      return;
    }
    const host = node.offsetParent ?? node.parentElement;
    const read = () => {
      if (!host) return;
      const next = clearanceFor(host.getBoundingClientRect().bottom, node.getBoundingClientRect().top);
      setClearance((was) => (was === next ? was : next));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    if (host) observer.observe(host);
    return () => observer.disconnect();
  }, [node]);
  return [attach, clearance];
}
