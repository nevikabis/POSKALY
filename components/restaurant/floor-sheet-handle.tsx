"use client";

import { useRef, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";

/** How far a finger has to travel along the handle for the sheet to follow it (a shorter press is a tap). */
const DRAG_TO_MOVE = 24;

/**
 * DC-17 (second try): the grab bar of the floor editor's bottom sheet on a phone. The sheet opens at its peek height (the table's name, the
 * main fields and Save), so the canvas above it stays in view; this bar opens it fully and closes it back, by a drag (up opens, down
 * closes) or by a tap on the bar, whose word ("More", "Less") says what it does (nothing hides behind a gesture, D-58). A 44 px target.
 */
export function FloorSheetHandle({ expanded, more, less, onChange }: { expanded: boolean; more: string; less: string; onChange: (expanded: boolean) => void }) {
  const from = useRef<number | null>(null);
  const dragged = useRef(false);
  return (
    <Button
      type="button"
      variant={null}
      size={null}
      className="h-11 min-w-0 flex-1 touch-none flex-col gap-1 rounded-control text-caption font-normal text-ink-2 focus-visible:ring-foreground focus-visible:ring-offset-0"
      aria-expanded={expanded}
      data-floor-sheet-handle=""
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        from.current = event.clientY;
        dragged.current = false;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerUp={(event: PointerEvent<HTMLButtonElement>) => {
        const start = from.current;
        from.current = null;
        if (start === null) return;
        const travelled = event.clientY - start;
        if (Math.abs(travelled) < DRAG_TO_MOVE) return;
        dragged.current = true;
        onChange(travelled < 0);
      }}
      onClick={() => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        onChange(!expanded);
      }}
    >
      <span aria-hidden className="h-1 w-10 rounded-full bg-border-strong" />
      {expanded ? less : more}
    </Button>
  );
}
