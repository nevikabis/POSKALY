/**
 * Step 0 (D-381): every native list answers `{ items, nextCursor }` for `?limit=&cursor=`, small lists included. A
 * screen that needs the whole of a small, bounded list (a picker's choices, a settings table, a checklist) reads it
 * with this: page after page at the largest limit, following `nextCursor` until it is null. The one walk for both apps
 * (the back office and its till, the admin console); S0-WIRE, S0-REDS and S0-HR each wrote one, joined here at the
 * step 0 merge. Client-safe.
 *
 *   const profiles = await everyPage((cursor) => native(api.GET("/api/v1/kiosk/profiles", { params: { query: { limit: PAGE_LIMIT_MAX, cursor } } })));
 *
 * A list that can grow without bound is not read whole: its screen pages ("Load more") instead. The walk stops after
 * `maxPages` (a list longer than a picker can show is cut, never read for ever: `everyPageOf` says so with `more`),
 * and at once when a page hands back the cursor it was asked with (a broken cursor cannot loop).
 */

/** The largest `limit` a list takes (contracts' `LIST_LIMIT_MAX`, kept here so a page does not bundle the contracts). */
export const PAGE_LIMIT_MAX = 200;

/** The most pages one walk reads: 20 pages of 200 is 4,000 rows, more than any picker shows. */
export const EVERY_PAGE_MAX_PAGES = 20;

/** A native list's page (R-13). */
export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** Every item of a list, in its order, and whether the walk stopped before the last page (`more`). */
export async function everyPageOf<T>(
  readPage: (cursor: string | undefined) => Promise<CursorPage<T>>,
  maxPages = EVERY_PAGE_MAX_PAGES,
): Promise<{ items: T[]; more: boolean }> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const answer = await readPage(cursor);
    items.push(...answer.items);
    if (!answer.nextCursor || answer.nextCursor === cursor) return { items, more: false };
    cursor = answer.nextCursor;
  }
  return { items, more: true };
}

/** Every item of a list, in its order: `readPage` reads one page from `cursor` (undefined for the first). */
export async function everyPage<T>(readPage: (cursor: string | undefined) => Promise<CursorPage<T>>, maxPages = EVERY_PAGE_MAX_PAGES): Promise<T[]> {
  return (await everyPageOf(readPage, maxPages)).items;
}
