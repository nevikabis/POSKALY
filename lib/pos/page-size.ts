/**
 * Page sizes for the register's catalogue reads.
 *
 * A module of their own, free of imports, because both sides of the
 * connection need them: the server route that pages the catalogue and the
 * client that filters a snapshot offline (main-app's lib/pos/page-size.ts).
 */

/**
 * One page of the grid: what it loads first and again each time it is
 * scrolled to the end, and what the offline filter returns at most by default.
 */
export const POS_PRODUCT_PAGE_SIZE = 50;

/**
 * Ceiling for a single call. The offline snapshot pages through with this so
 * a large catalogue costs a handful of round trips rather than hundreds.
 */
export const MAX_POS_PRODUCT_PAGE_SIZE = 500;
