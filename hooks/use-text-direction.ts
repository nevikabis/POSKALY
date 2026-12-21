"use client";

import { useCallback, useState } from "react";

/**
 * Whether an element is laid out right to left, read from the element once it
 * mounts: for a drawing that places its own text. An SVG `text-anchor` follows
 * the direction the text inherits, so under `dir="rtl"` a chart's
 * "end"-anchored axis label turns round and runs into the plot. Read from the
 * element rather than the language, so the viewer's right-to-left preference
 * counts too. Left to right until mounted.
 */
export function useTextDirection<T extends Element>(): [ref: (node: T | null) => void, rtl: boolean] {
  const [rtl, setRtl] = useState(false);
  const ref = useCallback((node: T | null) => {
    if (node) setRtl(getComputedStyle(node).direction === "rtl");
  }, []);
  return [ref, rtl];
}
