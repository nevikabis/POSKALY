"use client";

import * as React from "react";

/** How long the mouse rests on a category before its products show. */
const HOVER_PICK_DELAY_MS = 200;

/**
 * Resting the mouse on a category (the till's rail, the category strip) shows
 * its products, as a click does, after a moment, so passing over the list on
 * the way does not ask for each. Leaving keeps the choice: the mouse goes on
 * to the products. A finger has no hover, so a tap stays the click's alone.
 * `onPicked` hears of a pick the hover made, just before it is made.
 *
 * `clicked` says what a click on a category chooses: the chosen one again goes
 * back to all (""), except a click on the one the hover just chose with the
 * mouse still on it, which only confirms it, else the click would undo it.
 */
export function useHoverPick(selected: string, onSelect: (value: string) => void, onPicked?: () => void) {
  const timerRef = React.useRef<number | null>(null);
  // The category the hover chose, while the mouse still rests on it.
  const pickedRef = React.useRef<string | null>(null);
  const latest = React.useRef({ selected, onSelect, onPicked });
  React.useEffect(() => {
    latest.current = { selected, onSelect, onPicked };
  });

  const cancel = React.useCallback(() => {
    if (timerRef.current === null) return;
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  React.useEffect(() => cancel, [cancel]);

  const enter = React.useCallback(
    (event: React.PointerEvent, value: string) => {
      if (event.pointerType !== "mouse") return;
      cancel();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (latest.current.selected === value) return;
        pickedRef.current = value;
        latest.current.onPicked?.();
        latest.current.onSelect(value);
      }, HOVER_PICK_DELAY_MS);
    },
    [cancel],
  );

  const leave = React.useCallback(() => {
    cancel();
    pickedRef.current = null;
  }, [cancel]);

  const clicked = React.useCallback(
    (value: string) => {
      cancel();
      const confirms = pickedRef.current === value;
      pickedRef.current = null;
      return !confirms && latest.current.selected === value ? "" : value;
    },
    [cancel],
  );

  return { enter, leave, clicked };
}
