"use client";

import { useState, type ReactNode } from "react";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { ArrowUpDown } from "@/components/icons/i/arrow-up-down";
import { Search } from "@/components/icons/i/search";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableScrollFrame } from "@/components/ui/table-scroll-frame";
import { useReportText } from "@/components/reports/use-report-text";
import { cn } from "@/lib/utils";

type SortValue = string | number | null;

export interface ReportTableColumn<T> {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Money, counts and percentages: set to the end, in figures of one width. */
  numeric?: boolean;
  /** What the column sorts by; without it the header is no sort button. */
  sortValue?: (row: T) => SortValue;
  /** The words a search finds in this column (what the screen shows); `sortValue`'s otherwise. */
  searchText?: (row: T) => string;
  /** On the header, the cells and the totals line alike, e.g. `hidden lg:table-cell`. */
  className?: string;
}

interface ReportTableProps<T> {
  /** Inside a card: no border, corners or shadow of its own (P4, no card in a card). */
  bare?: boolean;
  rows: T[];
  columns: ReportTableColumn<T>[];
  rowKey: (row: T, index: number) => string;
  /** The totals line, by column id; the first column's is its label, "Total" unless given. */
  totals?: Partial<Record<string, ReactNode>>;
  /** Drawn instead of the table when there is no row. */
  emptyMessage: ReactNode;
  /** Rows a page shows; more than these read a page at a time. */
  pageSize?: number;
  /** The search box shows past this many rows. */
  searchFrom?: number;
  rowClassName?: (row: T) => string | undefined;
}

type Sort = { id: string; dir: 1 | -1 };

/** Two values in order: numbers by value, words in the reader's language, empty ones last. */
function compareValues(a: SortValue, b: SortValue, locale: string): number {
  if (a === null || a === "") return b === null || b === "" ? 0 : 1;
  if (b === null || b === "") return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), locale, { numeric: true });
}

/**
 * A report's table, the one look every report and summary shares (the
 * reports hub, Sales History): its rows searched, sorted by a column and read
 * a page at a time (R12), with the totals line under them. A list of records
 * to filter and page on the server is a DataTable instead.
 */
export function ReportTable<T>({ rows, columns, rowKey, totals, emptyMessage, pageSize = 50, searchFrom = 10, rowClassName, bare = false }: ReportTableProps<T>) {
  const { t, locale } = useReportText();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort | null>(null);
  const [page, setPage] = useState(1);

  if (rows.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-border p-6 text-center text-small text-ink-3" data-testid="report-empty">
        {emptyMessage}
      </p>
    );
  }

  const term = search.trim().toLocaleLowerCase(locale);
  const textOf = (column: ReportTableColumn<T>, row: T) => (column.searchText ? column.searchText(row) : column.sortValue ? String(column.sortValue(row) ?? "") : "");
  const matching = term ? rows.filter((row) => columns.some((column) => textOf(column, row).toLocaleLowerCase(locale).includes(term))) : rows;
  const sortColumn = sort ? columns.find((column) => column.id === sort.id) : undefined;
  const shownRows =
    sort && sortColumn?.sortValue ? [...matching].sort((a, b) => sort.dir * compareValues(sortColumn.sortValue!(a), sortColumn.sortValue!(b), locale)) : matching;
  const pages = Math.max(1, Math.ceil(shownRows.length / pageSize));
  const currentPage = Math.min(page, pages);
  const pageRows = shownRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const sortBy = (id: string) => {
    setSort((current) => (current?.id !== id ? { id, dir: 1 } : current.dir === 1 ? { id, dir: -1 } : null));
    setPage(1);
  };
  const first = columns[0]?.id;

  return (
    <div className="space-y-3">
      {rows.length > searchFrom ? (
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder={t("reports.ui.search")}
            aria-label={t("reports.ui.search")}
            className="ps-9"
            data-testid="report-search"
          />
        </div>
      ) : null}
      {/* MR-4 (the owner's choice): the table on a phone too; its columns scroll sideways. A desktop paints the
          scrollbar (`scrollbar-visible`); on every screen the kit's TableScrollFrame marks the edge with more past it. */}
      <TableScrollFrame
        className={bare ? "[&_thead_tr]:bg-subtle" : "overflow-hidden rounded-card border border-border bg-card shadow-card [&_thead_tr]:bg-subtle"}
        labels={{ left: t("pos.scrollLeft"), right: t("pos.scrollRight") }}
      >
        <Table data-testid="report-table" containerClassName="scrollbar-visible">
          <TableHeader>
            <TableRow>
              {columns.map((column) => {
                const align = column.numeric && "text-end";
                if (!column.sortValue) {
                  return (
                    <TableHead key={column.id} className={cn("whitespace-nowrap", align, column.className)}>
                      {column.header}
                    </TableHead>
                  );
                }
                const sorted = sort?.id === column.id ? sort.dir : 0;
                const Icon = sorted === 1 ? ArrowUp : sorted === -1 ? ArrowDown : ArrowUpDown;
                return (
                  <TableHead
                    key={column.id}
                    aria-sort={sorted === 1 ? "ascending" : sorted === -1 ? "descending" : "none"}
                    className={cn("whitespace-nowrap", align, column.className)}
                  >
                    <button
                      type="button"
                      onClick={() => sortBy(column.id)}
                      className={cn("inline-flex items-center gap-1 hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-ring", column.numeric && "flex-row-reverse")}
                      aria-label={t("reports.ui.sortBy", { column: column.header })}
                    >
                      {column.header}
                      <Icon className={cn("h-3.5 w-3.5", sorted ? "opacity-100" : "opacity-40")} aria-hidden />
                    </button>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {pageRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="py-6 text-center text-small text-ink-3">
                  {t("reports.ui.noMatch")}
                </TableCell>
              </TableRow>
            ) : null}
            {pageRows.map((row, index) => (
              <TableRow key={rowKey(row, index)} className={rowClassName?.(row)}>
                {columns.map((column) => (
                  <TableCell key={column.id} className={cn("whitespace-nowrap", column.numeric && "text-end tabular-nums", column.className)}>
                    {column.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
          {totals ? (
            <tfoot className="border-t border-border bg-subtle">
              <TableRow data-testid="report-totals">
                {columns.map((column) => (
                  <TableCell key={column.id} className={cn("whitespace-nowrap font-semibold", column.numeric && "text-end tabular-nums", column.className)}>
                    {column.id === first ? (totals[column.id] ?? t("reports.ui.totals")) : (totals[column.id] ?? "")}
                  </TableCell>
                ))}
              </TableRow>
            </tfoot>
          ) : null}
        </Table>
      </TableScrollFrame>
      {pages > 1 ? (
        <div className="flex items-center justify-end gap-2 text-small" data-testid="report-pages">
          <span className="text-ink-3">{t("reports.ui.page", { page: currentPage, pages })}</span>
          <Button type="button" variant="secondary" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>
            {t("reports.ui.previous")}
          </Button>
          <Button type="button" variant="secondary" size="sm" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}>
            {t("reports.ui.next")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
