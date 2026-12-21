"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { LayoutGrid } from "@/components/icons/i/layout-grid";
import { List } from "@/components/icons/i/list";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { DEFAULT_PER_ROW, parseProductView, PER_ROW_CHOICES, type ProductView } from "@/lib/pos/product-view";
import { cn } from "@/lib/utils";

/**
 * How the till shows its products (COUNTER-2 §4.6): 4, 5, 6, 7 or 8 cards in a row, then a separator and the List. Each
 * register's own choice, kept on its device. Sits in the category strip's trailing slot; hidden in the Counter (always a list)
 * and capped at 6 in the Aisle picker, which is narrower (`maxPerRow`). In a narrow strip (a container under 700 px) it shrinks to its
 * icon and the number, so the categories keep the width.
 *
 * The trigger says the number of cards on screen (`shown`, the choice clamped by the pane's width: D-52), not the number chosen,
 * so a 6 that fits only 5 reads "5 per row", and the menu ticks that same number: what is ticked is what is on screen. The menu lists
 * only the counts the pane can hold (from 4 up to `shown`'s clamp), then the List; a larger choice made on a wider pane is kept and
 * comes back when the pane is wide enough.
 */
export function PerRowSelect({ value, shown, onChange, maxPerRow, className, contentClassName }: { value: ProductView; /** The cards that fit the pane, when fewer than the choice. */ shown?: number; onChange: (value: ProductView) => void; maxPerRow?: number; className?: string; contentClassName?: string }) {
  const t = useTranslations("pos.search");
  const tf = useFallbackTranslator(useTranslations());
  // Only the counts the pane can hold (never fewer than the first), so every item in the menu can be what is on screen.
  const fits = Math.max(PER_ROW_CHOICES[0], shown ?? Number.POSITIVE_INFINITY);
  const choices = PER_ROW_CHOICES.filter((count) => count <= fits && (maxPerRow === undefined || count <= maxPerRow));
  const onScreen = value === "list" ? value : Math.min(value, shown ?? value);
  const words = onScreen === "list" ? tf("pos.till2.list", "List") : t("perRow", { count: onScreen });
  return (
    <Select value={String(onScreen)} onValueChange={(next) => onChange(parseProductView(next))}>
      <SelectTrigger className={cn("h-12 w-auto min-w-36 shrink-0 rounded-full @max-[700px]:min-w-0 @max-[700px]:px-3 border border-border bg-card text-base shadow-e1 transition-colors hover:bg-muted", className)} aria-label={t("perRowLabel")} title={t("perRowLabel")}>
        <SelectValue>
          <span className="@max-[700px]:hidden">{words}</span>
          <span aria-hidden className="hidden items-center gap-1.5 @max-[700px]:flex">
            {onScreen === "list" ? <List className="size-5" /> : <LayoutGrid className="size-5" />}
            {onScreen === "list" ? null : onScreen}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent className={contentClassName}>
        {choices.map((count) => (
          <SelectItem key={count} value={String(count)}>
            {t("perRow", { count })}
          </SelectItem>
        ))}
        <SelectSeparator />
        <SelectItem value="list">{tf("pos.till2.list", "List")}</SelectItem>
      </SelectContent>
    </Select>
  );
}

/**
 * Where the per-row menu is hidden (under 1024, where the card count is fixed by the width) the choice between cards and the List
 * stays reachable: one icon button that holds the List. A register whose saved view is the List on a wide screen can still get
 * back to cards on a tablet.
 */
export function ListToggle({ value, onChange, className }: { value: ProductView; onChange: (value: ProductView) => void; className?: string }) {
  const tp = useTranslations("pos");
  const isList = value === "list";
  const label = tp("aisle.linesAsList");
  return (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      aria-pressed={isList}
      aria-label={label}
      title={label}
      onClick={() => onChange(isList ? DEFAULT_PER_ROW : "list")}
      className={cn("size-12 shrink-0 rounded-full border border-border bg-card shadow-e1 hover:bg-muted", isList && "border-foreground", className)}
      data-list-toggle=""
    >
      <List aria-hidden />
    </Button>
  );
}
