/**
 * When the till's product grid asks again (pos-terminal's product effect).
 *
 * A question already answered is not asked twice — except when the answer
 * came from the offline snapshot and a newer snapshot has arrived since. On a
 * reload with the network down the first query fails before the stored
 * catalogue is read back from IndexedDB, so it was answered from an empty
 * snapshot: the grid said "No stock recorded" and stayed empty, categories
 * and all, until the cashier typed a search (Q1, production build, network
 * cut). The same rule refreshes the grid from the server once a fresh
 * snapshot is pulled after the connection returns.
 *
 * Client-safe: no imports.
 */
export function gridNeedsRequery(params: {
  /** The question the grid's filters ask now. */
  query: string;
  /** The question the grid's rows answer. */
  appliedQuery: string;
  /** The snapshot those rows were filtered from, or null when the server answered. */
  answeredFrom: unknown;
  /** The snapshot the till holds now. */
  snapshot: unknown;
}): boolean {
  if (params.query !== params.appliedQuery) return true;
  return params.answeredFrom !== null && params.answeredFrom !== params.snapshot;
}
