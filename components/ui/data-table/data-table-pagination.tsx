"use client";

import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { ChevronsLeft } from "@/components/icons/i/chevrons-left";
import { ChevronsRight } from "@/components/icons/i/chevrons-right";
import {
  isCursorPagination,
  type DataTableCursorMove,
  type DataTableCursorPagination,
  type DataTablePagination as PaginationType,
  type DataTablePaginationLabels,
} from "./types";

interface DataTablePaginationProps {
  /** posify-cloud (D-176): Posify's pages, or a native list's cursor pages. */
  pagination: PaginationType | DataTableCursorPagination;
  onPageChange?: (page: number) => void;
  /** Cursor mode: Next or Previous. */
  onCursorPageChange?: (move: DataTableCursorMove) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
  labels?: DataTablePaginationLabels;
  /** Cursor mode: how many rows this page holds (there is no total to count from). */
  rowCount?: number;
}

/** Rows per page when a list does not say (B4: one default, 20, everywhere). */
export const DEFAULT_PAGE_SIZE = 20;

/** A page size the list cannot show (missing, zero, NaN) is the default, so the field never reads empty. */
const usablePageSize = (size: number | undefined) => (size !== undefined && Number.isFinite(size) && size > 0 ? size : DEFAULT_PAGE_SIZE);

export function DataTablePagination({
  pagination,
  onPageChange,
  onCursorPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 30, 50, 100],
  labels,
  rowCount,
}: DataTablePaginationProps) {
  const t = useTranslations();
  const tt = (key: string, fallback: string) => {
    try {
      return t(key);
    } catch {
      return fallback;
    }
  };
  const text = {
    showing: labels?.showing ?? tt("ui.dataTable.showing", "Showing"),
    to: labels?.to ?? tt("ui.dataTable.to", "to"),
    of: labels?.of ?? tt("ui.dataTable.of", "of"),
    results: labels?.results ?? tt("ui.dataTable.results", "results"),
    rowsPerPage:
      labels?.rowsPerPage ?? tt("ui.dataTable.rowsPerPage", "Rows per page"),
    // W4.4: the names of the icon-only buttons (a screen reader and a speech-control user need them).
    firstPage: tt("ui.dataTable.firstPage", "First page"),
    previousPage: labels?.previous ?? tt("ui.dataTable.previousPage", "Previous page"),
    nextPage: labels?.next ?? tt("ui.dataTable.nextPage", "Next page"),
    lastPage: tt("ui.dataTable.lastPage", "Last page"),
  };
  if (isCursorPagination(pagination)) {
    return (
      <CursorPagination
        pagination={pagination}
        rowCount={rowCount ?? 0}
        onCursorPageChange={onCursorPageChange}
        onPageSizeChange={onPageSizeChange}
        pageSizeOptions={pageSizeOptions}
        text={text}
        labels={labels}
      />
    );
  }
  const { page, total, totalPages } = pagination;
  const pageSize = usablePageSize(pagination.pageSize);
  const safeTotalPages = Math.max(totalPages || 1, 1);
  const safePage = Math.min(Math.max(page || 1, 1), safeTotalPages);
  const hasResults = total > 0;

  // A list may start at a size the choices lack (Campaigns opens at 25): it is
  // one of them too, or the field shows nothing.
  const sizeChoices = [...new Set([...pageSizeOptions, pageSize])]
    .filter((size) => Number.isFinite(size) && size > 0)
    .sort((a, b) => a - b);

  const startItem = hasResults ? (safePage - 1) * pageSize + 1 : 0;
  const endItem = hasResults ? Math.min(safePage * pageSize, total) : 0;

  // Generate page numbers to show
  const getPageNumbers = () => {
    const pages: (number | "ellipsis")[] = [];
    const showPages = 5;

    if (safeTotalPages <= showPages + 2) {
      // Show all pages if not too many
      for (let i = 1; i <= safeTotalPages; i++) {
        pages.push(i);
      }
    } else {
      // Always show first page
      pages.push(1);

      if (safePage > 3) {
        pages.push("ellipsis");
      }

      // Show pages around current page
      const start = Math.max(2, safePage - 1);
      const end = Math.min(safeTotalPages - 1, safePage + 1);

      for (let i = start; i <= end; i++) {
        pages.push(i);
      }

      if (safePage < safeTotalPages - 2) {
        pages.push("ellipsis");
      }

      // Always show last page
      if (safeTotalPages > 1) {
        pages.push(safeTotalPages);
      }
    }

    return pages;
  };

  return (
    // Laid out by its own width, not the screen's: a table in a settings card
    // at 768px (the sidebar beside it) is about 420px wide, and the viewport
    // breakpoint put the full row there, breaking "Showing 1 to 10 of 23
    // results" over four lines. The full row needs about 740px.
    <div className="@container pt-4">
    <div className="flex flex-col gap-3 @2xl:flex-row @2xl:items-center @2xl:justify-between">
      <div className="flex items-center gap-2 text-small tabular-nums text-ink-3">
        <span>
          {text.showing} {startItem} {text.to} {endItem} {text.of} {total}{" "}
          {text.results}
        </span>
      </div>

      <div className="flex w-full flex-col gap-3 @2xl:w-auto @2xl:flex-row @2xl:items-center @2xl:gap-6">
        {/* Page size selector */}
        {onPageSizeChange && (
          <div className="flex items-center justify-between gap-2 @2xl:justify-start">
            <span className="text-small text-ink-3">
              {text.rowsPerPage}
            </span>
            <Select
              value={String(pageSize)}
              onValueChange={(value) => onPageSizeChange(Number(value))}
            >
              <SelectTrigger size="sm" className="h-8 w-[76px] rounded-button" aria-label={text.rowsPerPage}>
                <SelectValue placeholder={pageSize}>{pageSize}</SelectValue>
              </SelectTrigger>
              <SelectContent side="top">
                {sizeChoices.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Pagination controls */}
        <div className="flex items-center justify-between gap-1 @2xl:justify-start">
          {/* First page */}
          <Button
            variant="quiet"
            size="icon"
            className="hidden size-8 @2xl:inline-flex"
            aria-label={text.firstPage}
            onClick={() => onPageChange?.(1)}
            disabled={safePage === 1}
          >
            <ChevronsLeft className="h-4 w-4 rtl:rotate-180" />
          </Button>

          {/* Previous page */}
          <Button
            variant="quiet"
            size="icon"
            className="size-8"
            aria-label={text.previousPage}
            onClick={() => onPageChange?.(safePage - 1)}
            disabled={safePage === 1}
          >
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
          </Button>

          {/* Page numbers */}
          <div className="hidden items-center gap-1 @2xl:flex">
            {getPageNumbers().map((pageNum, index) =>
              pageNum === "ellipsis" ? (
                <span
                  key={`ellipsis-${index}`}
                  className="px-2 text-ink-3"
                >
                  ...
                </span>
              ) : (
                <Button
                  key={pageNum}
                  variant={safePage === pageNum ? "secondary" : "quiet"}
                  size="icon"
                  className="size-8"
                  onClick={() => onPageChange?.(pageNum)}
                >
                  {pageNum}
                </Button>
              )
            )}
          </div>
          <span className="text-caption font-normal text-ink-3 @2xl:hidden">
            {safePage}/{safeTotalPages}
          </span>

          {/* Next page */}
          <Button
            variant="quiet"
            size="icon"
            className="size-8"
            aria-label={text.nextPage}
            onClick={() => onPageChange?.(safePage + 1)}
            disabled={safePage === safeTotalPages}
          >
            <ChevronRight className="h-4 w-4 rtl:rotate-180" />
          </Button>

          {/* Last page */}
          <Button
            variant="quiet"
            size="icon"
            className="hidden size-8 @2xl:inline-flex"
            aria-label={text.lastPage}
            onClick={() => onPageChange?.(safeTotalPages)}
            disabled={safePage === safeTotalPages}
          >
            <ChevronsRight className="h-4 w-4 rtl:rotate-180" />
          </Button>
        </div>
      </div>
    </div>
    </div>
  );
}

/**
 * posify-cloud (W0.3a, D-176): a native list's cursor pages (R2.3). No total and no page to jump
 * to: the rows on this page counted from the walk's place, the page size, Previous over the pages
 * already seen and Next while the answer names a next cursor. The same chrome as Posify's pages.
 */
function CursorPagination({
  pagination,
  rowCount,
  onCursorPageChange,
  onPageSizeChange,
  pageSizeOptions,
  text,
  labels,
}: {
  pagination: DataTableCursorPagination;
  rowCount: number;
  onCursorPageChange?: (move: DataTableCursorMove) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions: number[];
  text: { showing: string; to: string; rowsPerPage: string; previousPage: string; nextPage: string };
  labels?: DataTablePaginationLabels;
}) {
  const { pageIndex, nextCursor } = pagination;
  const pageSize = usablePageSize(pagination.pageSize);
  const place = Math.max(pageIndex, 0);
  const startItem = rowCount > 0 ? place * pageSize + 1 : 0;
  const endItem = rowCount > 0 ? place * pageSize + rowCount : 0;
  const sizeChoices = [...new Set([...pageSizeOptions, pageSize])].filter((size) => Number.isFinite(size) && size > 0).sort((a, b) => a - b);

  return (
    <div className="@container pt-4" data-pagination="cursor">
      <div className="flex flex-col gap-3 @2xl:flex-row @2xl:items-center @2xl:justify-between">
        <div className="flex items-center gap-2 text-small tabular-nums text-ink-3">
          <span>
            {text.showing} {startItem} {text.to} {endItem}
          </span>
        </div>

        <div className="flex w-full flex-col gap-3 @2xl:w-auto @2xl:flex-row @2xl:items-center @2xl:gap-6">
          {onPageSizeChange && (
            <div className="flex items-center justify-between gap-2 @2xl:justify-start">
              <span className="text-small text-ink-3">{text.rowsPerPage}</span>
              <Select value={String(pageSize)} onValueChange={(value) => onPageSizeChange(Number(value))}>
                <SelectTrigger size="sm" className="h-8 w-[76px] rounded-button" aria-label={text.rowsPerPage}>
                  <SelectValue placeholder={pageSize}>{pageSize}</SelectValue>
                </SelectTrigger>
                <SelectContent side="top">
                  {sizeChoices.map((size) => (
                    <SelectItem key={size} value={String(size)}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="flex items-center justify-between gap-1 @2xl:justify-start">
            <Button
              variant="quiet"
              size="icon"
              className="size-8"
              aria-label={text.previousPage}
              data-cursor-move="previous"
              onClick={() => onCursorPageChange?.("previous")}
              disabled={place === 0}
            >
              <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
            </Button>
            <span className="px-2 text-caption font-normal tabular-nums text-ink-3">{place + 1}</span>
            <Button
              variant="quiet"
              size="icon"
              className="size-8"
              aria-label={text.nextPage}
              data-cursor-move="next"
              onClick={() => onCursorPageChange?.("next")}
              disabled={nextCursor === null}
            >
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
