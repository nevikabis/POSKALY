"use client";

import { useCallback, useMemo, useState } from "react";
import type { DataTableCursorMove, DataTableCursorPagination } from "./types";

/**
 * posify-cloud (W0.3a, D-176): the walk over a native list's keyset pages, for the DataTable's
 * cursor mode. The platform's lists answer `?limit=&cursor=` with `{ items, nextCursor }` (R2.3,
 * D-101): a page is named by the cursor that leads to it, so going back is going to a cursor seen
 * before, and the trail of those is all the state there is. A screen keeps it as Posify's screens
 * keep their page number, outside the table, which stays controlled:
 *
 *   const pages = useCursorPages(20);
 *   const answer = useList(`/api/v1/devices`, pages.query);            // { items, nextCursor }
 *   <DataTable data={answer.items} pagination={pages.pagination(answer.nextCursor)}
 *     onCursorPageChange={(move) => pages.move(move, answer.nextCursor)}
 *     onPageSizeChange={(size) => pages.reset(size)} />
 *
 * A change of filter, search or order starts the walk again (`reset()`): a cursor belongs to the
 * order and the filters it was made under.
 */
export interface CursorPagesState {
  pageSize: number;
  /** The cursors of the pages walked so far, the current page's last; the first page's is null. */
  trail: (string | null)[];
}

export type CursorPagesAction = { type: "next"; nextCursor: string | null } | { type: "previous" } | { type: "reset"; pageSize?: number };

export const startCursorPages = (pageSize: number): CursorPagesState => ({ pageSize, trail: [null] });

export function moveCursorPages(state: CursorPagesState, action: CursorPagesAction): CursorPagesState {
  switch (action.type) {
    case "next":
      // The last page names no next one: there is nowhere to go.
      return action.nextCursor === null ? state : { ...state, trail: [...state.trail, action.nextCursor] };
    case "previous":
      return state.trail.length <= 1 ? state : { ...state, trail: state.trail.slice(0, -1) };
    case "reset":
      return startCursorPages(action.pageSize ?? state.pageSize);
  }
}

/** What the current page asks for: `limit`, and `cursor` past the first page. */
export function cursorPageQuery(state: CursorPagesState): { limit: number; cursor?: string } {
  const cursor = state.trail[state.trail.length - 1];
  return cursor ? { limit: state.pageSize, cursor } : { limit: state.pageSize };
}

/** The DataTable's cursor pagination for the current page and its answer's `nextCursor`. */
export const cursorPagination = (state: CursorPagesState, nextCursor: string | null): DataTableCursorPagination => ({
  mode: "cursor",
  pageIndex: state.trail.length - 1,
  pageSize: state.pageSize,
  nextCursor,
});

export function useCursorPages(initialPageSize = 20) {
  const [state, setState] = useState(() => startCursorPages(initialPageSize));
  const query = useMemo(() => cursorPageQuery(state), [state]);
  const pagination = useCallback((nextCursor: string | null) => cursorPagination(state, nextCursor), [state]);
  const move = useCallback(
    (direction: DataTableCursorMove, nextCursor: string | null) =>
      setState((current) => moveCursorPages(current, direction === "next" ? { type: "next", nextCursor } : { type: "previous" })),
    [],
  );
  const reset = useCallback((pageSize?: number) => setState((current) => moveCursorPages(current, { type: "reset", pageSize })), []);
  return { query, pageIndex: state.trail.length - 1, pageSize: state.pageSize, pagination, move, reset };
}
