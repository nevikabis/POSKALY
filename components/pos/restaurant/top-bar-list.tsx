"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useMedia } from "./table-card";

/** The look of a tool with a word in the till's top row (Posmic keeps it in `pos-top-bar`, which this till has not got; W5-T1 may move it there). */
// TOUCH (owner, 26 Nov): 48 high on every width, the word at the body's size.
export const POS_TOOL_CHIP = "inline-flex h-12 shrink-0 touch-manipulation items-center gap-2 rounded-xl border px-3.5 text-small font-semibold [&_svg]:size-4";

/**
 * A header action that opens a list: a tool chip in the till's top row, that reads
 * "No table · 4" and opens a panel under it (a popover from 768 up, a bottom sheet on a phone). Drawn only while there is
 * something in it (`count` above 0). `children` gets `close`, so a row that leads somewhere shuts the panel first.
 * From 768 it anchors a popover, so the row never folds it into More (a hidden trigger cannot open its popover): `data-pos-tool-keep`.
 * Under 768 it opens a sheet held in the caller's state, so the row may fold it into More ("No table · 2") and the More row's
 * click on the hidden trigger opens the sheet. `open` and `onOpenChange` hold its open state in the caller (it keeps that through
 * the bar's re-parenting between the till's row and its own bar); without them it keeps its own.
 */
export function TopBarList({
  icon,
  label,
  count,
  title,
  ariaLabel,
  hook,
  open: openProp,
  onOpenChange,
  children,
}: {
  icon: ReactNode;
  label: string;
  count: number;
  /** The panel's heading. */
  title: string;
  /** The button's tooltip and description ("Orders at no table: 3"); its name is the words on it ("No table · 3"), which WCAG 2.5.3 asks. */
  ariaLabel: string;
  /** The `data-*` hook of the button and the panel: `data-tables-<hook>`. */
  hook: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: (close: () => void) => ReactNode;
}) {
  const wide = useMedia("(min-width: 768px)", true);
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const setOpen = onOpenChange ?? setOwn;
  if (count <= 0) return null;
  const close = () => setOpen(false);
  const trigger = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn(POS_TOOL_CHIP, "border-border bg-card text-foreground hover:bg-subtle data-[state=open]:border-border-strong data-[state=open]:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background")}
      title={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-pos-tool-keep={wide ? "" : undefined}
      data-pos-tool-label={label}
      data-state={open ? "open" : "closed"}
      {...(wide ? {} : { onClick: () => setOpen(true) })}
      {...{ [`data-tables-${hook}`]: "" }}
    >
      {icon}
      <span>{label}</span>
      <span aria-hidden>·</span>
      <span className="tabular-nums" data-pos-tool-count="">{count}</span>
    </Button>
  );
  if (wide) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent align="start" className="max-h-[60dvh] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-panel bg-popover p-0 shadow-e2" aria-label={title} {...{ [`data-tables-${hook}-panel`]: "" }}>
          <h2 className="px-5 pt-4 pb-2 text-title-3 text-foreground">{title}</h2>
          {children(close)}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <>
      {trigger}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" showCloseButton aria-describedby={undefined} className="max-h-[85dvh] gap-0 overflow-y-auto rounded-t-sheet p-0" {...{ [`data-tables-${hook}-panel`]: "" }}>
          <SheetTitle className="px-5 pt-5 pb-2 text-title-3 text-foreground">{title}</SheetTitle>
          {children(close)}
        </SheetContent>
      </Sheet>
    </>
  );
}
