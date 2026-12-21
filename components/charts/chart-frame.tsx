"use client";

import { useId, useState, type ReactNode } from "react";
import { TableFrame } from "@/components/common/table-frame";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/** One legend entry: a swatch (a colour variable) and its name; `dashed` draws a line mark, as the average and target lines are. */
export interface ChartLegendItem {
  label: string;
  color: string;
  dashed?: boolean;
}

/** The same data as the chart, as a table: the chart's accessible view (DESIGN section 4.11). */
export interface ChartTableData {
  /** The column heads; the first names the rows. */
  columns: string[];
  rows: ReactNode[][];
  caption?: string;
}

/**
 * The frame every chart sits in: the title above, the chart, the legend in
 * the footer, and a chart / table switch that shows the same data as a
 * table. Filters sit above the frame, never inside it (DESIGN section 4.11).
 * The words default to English; a screen passes its own.
 */
export function ChartFrame({
  title,
  actions,
  legend,
  table,
  words = { chart: "Chart", table: "Table", view: "View" },
  defaultView = "chart",
  className,
  children,
}: {
  title?: ReactNode;
  /** Right of the title, before the switch. */
  actions?: ReactNode;
  legend?: ChartLegendItem[];
  table: ChartTableData;
  words?: { chart: string; table: string; view: string };
  defaultView?: "chart" | "table";
  className?: string;
  children: ReactNode;
}) {
  const [view, setView] = useState<"chart" | "table">(defaultView);
  const id = useId();
  return (
    <section className={cn("flex min-w-0 flex-col gap-3", className)} data-slot="chart-frame">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {title ? (
          <h3 id={`${id}-title`} className="min-w-0 flex-1 text-title-3 text-ink">
            {title}
          </h3>
        ) : (
          <span className="flex-1" />
        )}
        {actions}
        <Tabs value={view} onValueChange={(next) => setView(next as "chart" | "table")}>
          <TabsList aria-label={words.view} className="h-8">
            <TabsTrigger value="chart">{words.chart}</TabsTrigger>
            <TabsTrigger value="table">{words.table}</TabsTrigger>
          </TabsList>
        </Tabs>
      </header>
      {view === "chart" ? (
        <div>{children}</div>
      ) : (
        <TableFrame>
          {table.caption ? <caption className="sr-only">{table.caption}</caption> : null}
          <TableHeader>
            <TableRow>
              {table.columns.map((column, index) => (
                <TableHead key={column} className={cn("text-caption text-ink-2", index > 0 && "text-end")}>
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.rows.map((row, rowIndex) => (
              <TableRow key={rowIndex}>
                {row.map((cell, index) => (
                  <TableCell key={index} className={cn("text-small", index > 0 && "text-end tabular-nums")}>
                    {cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
      {legend && legend.length > 0 && view === "chart" ? <ChartLegend items={legend} /> : null}
    </section>
  );
}

/** The legend in a chart's footer: marks coloured, words in ink. */
export function ChartLegend({ items, className }: { items: ChartLegendItem[]; className?: string }) {
  return (
    <ul className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5", className)}>
      {items.map((item) => (
        <li key={item.label} className="inline-flex items-center gap-2 text-caption text-ink-2">
          {item.dashed ? (
            <span className="w-3 border-t-2 border-dashed" style={{ borderColor: item.color }} aria-hidden />
          ) : (
            <span className="size-2.5 rounded-sm" style={{ backgroundColor: item.color }} aria-hidden />
          )}
          {item.label}
        </li>
      ))}
    </ul>
  );
}
