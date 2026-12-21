/**
 * List defaults the server pages and the client tables must agree on: the
 * page reads the URL with them, the table leaves them out of the URL. A plain
 * module (no "use client") so a server component can read the values.
 */

/** The brands list's sort when the URL names none. */
export const BRAND_DEFAULT_SORT = "name";
export const BRAND_PAGE_SIZE = 10;

/** The categories list's sibling order when the URL names none: display order. */
export const CATEGORY_SORT_FIELDS = ["order", "name", "products"] as const;
export type CategorySort = (typeof CATEGORY_SORT_FIELDS)[number];
export const CATEGORY_DEFAULT_SORT: CategorySort = "order";
