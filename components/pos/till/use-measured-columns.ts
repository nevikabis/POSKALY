"use client";

import * as React from "react";

/**
 * The cards in a row of a grid, by the width of an element that is always mounted. `columnsOf` maps that element's own width
 * (its `clientWidth`, padding included) to a column count (lib/pos/product-view.ts `gridColumnCount`); the state holds only that
 * count, so a window drag re-renders the screen when the count changes, not on each pixel. Pass `columnsOf` through `useCallback`:
 * a new one measures again before paint, so a changed choice never shows a frame of the old count. `watch` is a second element
 * whose resizing changes the answer (the rail beside the grid). Until the element is measured (the server, jsdom, no
 * `ResizeObserver`) the count is `columnsOf(0)`, which is the choice. Returns the ref callback for the element, then the count.
 */
export function useMeasuredColumns(columnsOf: (width: number) => number, watch?: Element | null): [(node: HTMLElement | null) => void, number] {
  const [node, setNode] = React.useState<HTMLElement | null>(null);
  const [measured, setMeasured] = React.useState<number | null>(null);
  React.useLayoutEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setMeasured(columnsOf(node.clientWidth));
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (watch) observer.observe(watch);
    measure();
    return () => observer.disconnect();
  }, [node, watch, columnsOf]);
  return [setNode, measured ?? columnsOf(0)];
}
