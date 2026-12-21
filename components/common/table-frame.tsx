import type { ComponentProps } from "react";
import { Table } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * The frame every table that is not a list sits in (2026-10-27): a
 * statement, a breakdown, rows typed or ticked into. The card table look
 * (DESIGN section 4.6): the same card, header row on Subtle and hairline rows
 * as the reports' ReportTable (components/reports/report-table.tsx), built
 * from the same Table parts, so a screen's tables read alike. A list of
 * records to search, filter and page is a DataTable instead.
 *
 * `bare` drops the card look (border, radius, shadow) for a table that sits
 * inside a card already (P4: no card in a card).
 */
export function TableFrame({
  className,
  tableClassName,
  bare = false,
  children,
  ...props
}: ComponentProps<"div"> & { tableClassName?: string; bare?: boolean }) {
  return (
    <div
      className={cn("overflow-x-auto [&_thead_tr]:bg-subtle", !bare && "rounded-card border border-border bg-card shadow-card", className)}
      {...props}
    >
      {/* A statement's names, memos and checks are sentences: they wrap rather than run off the side. Figures stay on one line. */}
      <Table className={cn("[&_td:not(.text-right):not(.tabular-nums)]:whitespace-normal", tableClassName)}>{children}</Table>
    </div>
  );
}

/** A totals or sum line at the foot of a framed table, as ReportTable draws its totals. */
export const TOTAL_ROW = "border-t border-border bg-subtle font-semibold hover:bg-subtle";
