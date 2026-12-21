import type { DataTableColumn, DataTablePhonePlace } from "./types";

/**
 * B4: where each column sits and which ones the page can do without. Pure, so the rules are tested without a table.
 */

/** Money just before the status, the status last; every other column keeps its place. */
export function orderColumns<T>(columns: readonly DataTableColumn<T>[]): DataTableColumn<T>[] {
  const plain = columns.filter((column) => !column.role);
  const money = columns.filter((column) => column.role === "money");
  const status = columns.filter((column) => column.role === "status");
  return [...plain, ...money, ...status];
}

/** The marks a cell of a folded table carries; globals.css places it by them (`[data-phone-fold]`). */
export interface PhoneCellMarks {
  "data-phone"?: DataTablePhonePlace;
  /** Which of the second line's three places a `sub` cell takes; the last one shrinks when the line is full, so they fill from the end. */
  "data-phone-sub"?: number;
  /** A title that takes the whole line (`DataTableColumn.phoneWide`). */
  "data-phone-wide"?: "";
}

const PHONE_SUB_PLACES = 3;

/** Each column's marks for the folded row, in the order of the columns given (the ones showing). */
export function phoneCellMarks<T>(columns: readonly DataTableColumn<T>[]): PhoneCellMarks[] {
  const subs = columns.filter((column) => column.phone === "sub").slice(0, PHONE_SUB_PLACES);
  return columns.map((column) => {
    if (column.phone === "title" && column.phoneWide) return { "data-phone": "title", "data-phone-wide": "" };
    if (column.phone !== "sub") return column.phone ? { "data-phone": column.phone } : {};
    const index = subs.indexOf(column);
    return index < 0 ? {} : { "data-phone": "sub", "data-phone-sub": PHONE_SUB_PLACES - subs.length + index + 1 };
  });
}

/** A cell with nothing to show: no value, an empty string, an empty list, or the dash a page writes for "none". */
export function isBlankValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "" || value.trim() === "—" || value.trim() === "-";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** True when the column opts in (`hideWhenEmpty`) and every row on the page leaves it empty. No rows: false. */
export function isEmptyOnPage<T>(column: DataTableColumn<T>, rows: readonly T[]): boolean {
  const rule = column.hideWhenEmpty;
  if (!rule || rows.length === 0) return false;
  if (typeof rule === "function") return rows.every((row) => rule(row));
  const key = column.accessorKey;
  if (!key) return false;
  return rows.every((row) => isBlankValue(row[key]));
}
