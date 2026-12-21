import "server-only";

/**
 * The opening dues a supplier payment pays (G2), inside the payment's unit of
 * work: lib/accounting/opening-dues.ts's own functions, under the names
 * purchasing has always called, each taking the caller's `tx`:
 *
 *   openOpeningDuesIn(tx, partyType, partyId, scope)
 *   payOpeningDue(tx, due, amount, currency)
 *   restoreOpeningDue(tx, id, amount, currency)
 */
export { openOpeningDuesIn, payOpeningDue, restoreOpeningDue } from "@/lib/accounting/opening-dues";

/** An opening due as the payment reads it: lib/accounting's record of it. */
export type { OpeningDueRecord as OpeningDueLike } from "@/lib/accounting/books-records";
