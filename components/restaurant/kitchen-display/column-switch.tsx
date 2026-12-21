"use client";

import { useTranslations } from "next-intl";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BOARD_COLUMNS, type BoardColumn } from "@/lib/restaurant/kitchen-board";

/**
 * POS-032: on a tablet held upright or a phone (under 1024 px) the three columns do not fit side by side, so one shows at
 * a time and this switch, full width and 44 px tall, picks it: "New 47 · Preparing 3 · Ready 2". It stays at the top while
 * the page scrolls. From 1024 px it is not drawn.
 */
export function ColumnSwitch({ value, counts, onValueChange }: { value: BoardColumn; counts: Readonly<Record<BoardColumn, number>>; onValueChange: (column: BoardColumn) => void }) {
  const t = useTranslations("restaurant.kitchen");
  return (
    <Tabs value={value} onValueChange={(next) => onValueChange(next as BoardColumn)} className="sticky top-[var(--dashboard-header-height,0px)] z-20 bg-card pb-2 lg:hidden" data-kitchen-column-switch="">
      <TabsList aria-label={t("columnSwitch")} className="h-12 w-full p-0.5">
        {BOARD_COLUMNS.map((column) => (
          <TabsTrigger key={column} value={column} count={counts[column] > 0 ? counts[column] : undefined} className="px-1.5 text-title-3 sm:px-3 dark:data-[state=active]:border-border-strong dark:data-[state=active]:bg-popover" data-kitchen-switch={column}>
            {t(`columns.${column}`)}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
