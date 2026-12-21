import "server-only";

/**
 * BT port wave 3: posmic's numbering. Posify's `nextDocumentNumber` seeds a new counter from the stored maximum inside
 * the caller's transaction, so posmic's `prepareDocumentNumber` (the seed taken before the transaction) has nothing to do.
 */
export { nextDocumentNumber } from "@/lib/numbering";

export async function prepareDocumentNumber(_options: { kind: string; prefix: string; seedFrom?: unknown }): Promise<void> {}
