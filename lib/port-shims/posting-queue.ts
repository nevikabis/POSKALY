import type { Tx } from "@/lib/pg/transaction";

/**
 * BT port wave 4: posmic's accounting/posting-queue. Posify has no job queue, so postings are never queued in the
 * document's transaction: `postingsQueued()` is false and callers post right after the commit (`postEventSafely`),
 * which is posmic's own path outside a request.
 */
export function postingsQueued(): boolean {
  return false;
}

export async function queuePosting(_tx: Tx, _event: string, _sourceId: unknown): Promise<void> {}
