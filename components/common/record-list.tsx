import * as React from "react";

import type { LucideIcon } from "@/components/icons/types";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * The kit's list of records with real columns (POS-106; SE13's dense framed table, AT1's head icons, IN27's faces): one frame, a
 * tinted head that names each column, column lines, 44px rows. For lists whose rows hold buttons or open a dialog; a list with
 * sorting, paging or a selection is `DataTable`.
 *
 * It follows its own width (a container query), not the window's: from 48rem the columns show; narrower (a phone, a column of a
 * board) each row folds to the lead, its second line and what stands at its end. `RecordLead` (the face, the name) and `RecordEnd`
 * (the action) stand in both; `RecordCell` is a column of the wide row, `RecordFold` the text that stands for them in the folded one.
 */
export interface RecordColumn {
  key: string;
  /** The column's name; nothing for the action's. */
  head?: React.ReactNode;
  icon?: LucideIcon;
  /** Its grid track: "minmax(0,2fr)", "7rem". */
  width: string;
  /** Figures stand at the end. */
  end?: boolean;
}

const Frame = "@container/records overflow-hidden rounded-card border border-border bg-card shadow-card";
const GRID = "@3xl/records:grid @3xl/records:grid-cols-(--record-columns) @3xl/records:gap-0 @3xl/records:px-0 @3xl/records:py-0";
const CELL = "min-w-0 items-center border-e border-border px-3 last:border-e-0";

/** The frame around one or more `RecordRows`, all on the same columns. */
function RecordList({ columns, className, style, children, ...props }: React.ComponentProps<"div"> & { columns: readonly RecordColumn[] }) {
  return (
    <div data-slot="record-list" className={cn(Frame, className)} style={{ ...style, "--record-columns": columns.map((column) => column.width).join(" ") } as React.CSSProperties} {...props}>
      <div aria-hidden className={cn("hidden border-b border-border-strong bg-muted text-caption text-ink-2", GRID)}>
        {columns.map(({ key, head, icon: Icon, end }) => (
          <span key={key} className={cn(CELL, "flex h-9 gap-1.5", end && "justify-end")}>
            {Icon ? <Icon className="size-3.5 shrink-0 text-ink-3" /> : null}
            <span className="truncate">{head}</span>
          </span>
        ))}
      </div>
      {children}
    </div>
  );
}

/** A band over a group of rows: its name and how many ("Arriving 5"). */
function RecordGroup({ icon: Icon, count, as: Title = "h2", className, children }: { icon?: LucideIcon; count?: React.ReactNode; as?: "h2" | "h3"; className?: string; children: React.ReactNode }) {
  return (
    <div data-slot="record-group" className={cn("flex h-10 items-center gap-2 border-b border-border bg-subtle px-3", className)}>
      {Icon ? <Icon className="size-4 shrink-0 text-ink-2" aria-hidden /> : null}
      <Title className="text-body font-semibold text-ink">
        {children}{" "}
        {count === undefined ? null : <span className="ms-1 inline-flex h-5 min-w-5 items-center justify-center rounded-badge bg-ink px-1.5 align-[1px] text-micro tabular-nums text-card">{count}</span>}
      </Title>
    </div>
  );
}

function RecordRows({ className, ...props }: React.ComponentProps<"ul">) {
  return <ul data-slot="record-rows" className={cn("divide-y divide-border", className)} {...props} />;
}

/** The row's layout, for the element that holds the cells (an `li`, or the button that opens the record). */
const RECORD_ROW = cn("grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2.5 text-start text-small transition-colors hover:bg-subtle @3xl/records:min-h-11 @3xl/records:items-stretch", GRID);

/** The first column: a face or mark, the name, and a second line. */
function RecordLead({ mark, className, children }: { mark?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <span data-slot="record-lead" className={cn("col-start-1 flex min-w-0 items-center gap-3 @3xl/records:border-e @3xl/records:border-border @3xl/records:px-3 @3xl/records:py-1.5", className)}>
      {/* The name is written beside it: the initials are for the eye alone. */}
      {mark ? <span aria-hidden className="contents">{mark}</span> : null}
      <span className="min-w-0 flex-1">{children}</span>
    </span>
  );
}

/** A column of the wide row; the folded row leaves it out, or with `keep` draws it on a line under the lead (beside its mark). */
function RecordCell({ end, keep, className, ...props }: React.ComponentProps<"span"> & { end?: boolean; keep?: boolean }) {
  return (
    <span
      data-slot="record-cell"
      className={cn(
        "min-w-0 items-center gap-1.5 @3xl/records:flex @3xl/records:text-body @3xl/records:border-e @3xl/records:border-border @3xl/records:px-3 @3xl/records:last:border-e-0",
        keep ? "col-start-1 ps-11 empty:hidden @3xl/records:col-start-auto @3xl/records:ps-3 @3xl/records:empty:flex" : "hidden",
        end && "@3xl/records:justify-end tabular-nums",
        className,
      )}
      {...props}
    />
  );
}

/** Text of the folded row alone. */
function RecordFold({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="record-fold" className={cn("block text-small text-ink-2 @3xl/records:hidden", className)} {...props} />;
}

/** The row's last column in both layouts: its action or its state. */
function RecordEnd({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="record-end" className={cn("col-start-2 row-span-3 row-start-1 flex shrink-0 items-center justify-end gap-2 self-center empty:hidden @3xl/records:col-start-auto @3xl/records:row-span-1 @3xl/records:row-start-auto @3xl/records:min-w-0 @3xl/records:self-stretch @3xl/records:px-3", className)} {...props} />;
}

/**
 * The rows of a list that is being read, in the place of `RecordRows`; `face` when its rows start with a face or a mark.
 *
 * `<RecordList columns={columns} aria-busy={!rows}>{rows ? <RecordRows>…</RecordRows> : <RecordLoading face />}</RecordList>`
 */
function RecordLoading({ rows = 6, face = false }: { rows?: number; face?: boolean }) {
  return (
    <RecordRows aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex min-h-11 items-center gap-3 px-3 py-2.5">
          {face ? <Skeleton className="size-8 rounded-full" /> : null}
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="ms-auto h-4 w-20" />
        </li>
      ))}
    </RecordRows>
  );
}

export { RecordList, RecordGroup, RecordRows, RecordLoading, RecordLead, RecordCell, RecordFold, RecordEnd, RECORD_ROW };
