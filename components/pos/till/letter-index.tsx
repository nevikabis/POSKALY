"use client";

import * as React from "react";
import { Star } from "@/components/icons/filled/star";
import { Button } from "@/components/ui/button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useTranslations } from "next-intl";
import { FAVOURITES_KEY, thinMarks, type LetterMark } from "@/lib/pos/letter-index";
import { cn } from "@/lib/utils";

/** One mark's height in px (`h-6`): a finger's position on the column reads as a mark by it. */
const MARK_PX = 24;
/** The column's own padding (`py-2`), top and bottom. */
const PADDING_PX = 16;

/**
 * The letter scroller at the grid's end edge (COUNTER-2 §4.10), as the phone's: a 28 px column with the star (only with favourites),
 * `#`, then A to Z and any other script's letters. Tap a mark, or drag over them, to jump the list to the first product under it; the
 * star opens Favourites. A mark with no product is quieter and jumps to the next. Each mark is named "Jump to K" for a reader and the
 * keyboard (Tab to a mark, Enter). The caller decides when it shows: no search, not on Favourites, 24 products or more in view, the
 * catalogue fully loaded and filed in order. The column takes the height its pane gives it: a pane too short for every mark (under
 * about 700 px) draws evenly spread ones, keeping the first and the last, instead of cutting the end off.
 */
export function LetterIndex({ marks: allMarks, onJump, onFavourites, className }: { marks: readonly LetterMark[]; onJump: (index: number) => void; onFavourites: () => void; className?: string }) {
  const tp = useTranslations("pos");
  const tf = useFallbackTranslator(useTranslations());
  const column = React.useRef<HTMLDivElement>(null);
  // How many marks the column's height holds (0: not measured yet, or no layout: all of them).
  const [capacity, setCapacity] = React.useState(0);
  React.useLayoutEffect(() => {
    const node = column.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setCapacity(Math.floor((node.clientHeight - PADDING_PX) / MARK_PX));
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);
  const marks = React.useMemo(() => thinMarks(allMarks, capacity), [allMarks, capacity]);
  const pressed = React.useRef(false);
  const last = React.useRef<string | null>(null);

  const markAt = (clientY: number): LetterMark | null => {
    const box = column.current?.getBoundingClientRect();
    if (!box) return null;
    const at = Math.floor((clientY - box.top) / MARK_PX);
    return marks[Math.min(marks.length - 1, Math.max(0, at))] ?? null;
  };
  const jumpTo = (mark: LetterMark) => {
    if (mark.firstIndex === null) return onFavourites();
    onJump(mark.firstIndex);
  };

  return (
    <div
      ref={column}
      role="group"
      aria-label={tf("pos.till2.letterIndex", "Jump to a letter")}
      className={cn("flex min-h-0 w-7 shrink-0 touch-none select-none flex-col items-stretch overflow-hidden py-2", className)}
      onPointerDown={() => {
        pressed.current = true;
        last.current = null;
      }}
      onPointerMove={(event) => {
        if (!pressed.current) return;
        const mark = markAt(event.clientY);
        if (!mark || mark.key === last.current) return;
        last.current = mark.key;
        jumpTo(mark);
      }}
      onPointerUp={() => {
        pressed.current = false;
      }}
      onPointerCancel={() => {
        pressed.current = false;
      }}
      data-letter-index=""
    >
      {marks.map((mark) => (
        <Button
          key={mark.key}
          type="button"
          variant={null}
          size={null}
          aria-label={mark.key === FAVOURITES_KEY ? tp("quickKeys.tab") : tf("pos.till2.jumpTo", "Jump to {letter}", { letter: mark.key })}
          onClick={() => jumpTo(mark)}
          className={cn("flex h-6 w-full shrink-0 items-center justify-center rounded-sm p-0 text-caption font-semibold hover:bg-muted", mark.present ? "text-foreground" : "text-ink-3")}
          data-letter={mark.key}
        >
          {mark.key === FAVOURITES_KEY ? <Star filled aria-hidden className="size-3.5 text-status-warning" /> : mark.key}
        </Button>
      ))}
    </div>
  );
}
