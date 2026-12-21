"use client";

import { useTranslations } from "next-intl";
import { CARD_CLEARANCE, CHAIR_REACH } from "@/components/restaurant/floor-table-card";
import { cn } from "@/lib/utils";
import { TableCard, useRoving, type TableFacts } from "./table-card";

/**
 * The room round the grid's cards (owner, 27 Nov: the chair marks overlapped the row above, the row below and the chips): the
 * marks reach `CHAIR_REACH` outside a card, so the cards keep `CARD_CLEARANCE` between them (32 across, 48 down, each more than
 * two reaches) and the grid keeps one reach plus a breath (16) from its own edge. Inline, so the numbers are the constants.
 */
export const GRID_SPACING = { columnGap: CARD_CLEARANCE.column, rowGap: CARD_CLEARANCE.row, edge: CHAIR_REACH + 3 } as const;

/**
 * RT (D4.1, D5.1): the tables as cards; as many a row as the width holds (12rem at least, 14rem at most, so a few cards stay
 * together and the set is centred in the canvas, TABLES-VIEW-2 §2); V7: one a row under 480px (two cards, their chair room and the canvas padding need 448). One list
 * of facts, the same the plan and the list read; a filtered-out table fades in place (`opacity-30`, `inert`). The tables are
 * one tab stop (arrows move).
 */
export function TableGrid({ facts, selectedId, formatPrice, onTap, className }: { facts: readonly TableFacts[]; selectedId: string | null; formatPrice: (amount: number) => string; onTap: (facts: TableFacts) => void; className?: string }) {
  const t = useTranslations("restaurant.till.rt");
  const rove = useRoving(facts.filter((each) => !each.faded).map((each) => each.table.id));
  return (
    <div
      role="group"
      aria-label={t("views.grid")}
      {...rove.containerProps}
      className={cn("my-auto w-full grid grid-cols-1 min-[480px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(12rem,14rem))] sm:justify-center", className)}
      style={{ columnGap: GRID_SPACING.columnGap, rowGap: GRID_SPACING.rowGap, padding: GRID_SPACING.edge }}
      data-rt-table-grid=""
    >
      {facts.map((each) => (
        <TableCard key={each.table.id} facts={each} selected={selectedId === each.table.id} formatPrice={formatPrice} onTap={() => onTap(each)} rove={rove.item(each.table.id)} />
      ))}
    </div>
  );
}
