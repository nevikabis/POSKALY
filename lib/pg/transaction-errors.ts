/**
 * The errors a unit of work answers with when the database, not the work
 * itself, is why it did not finish.
 *
 * lib/pg/transaction.ts throws these and re-exports them; this file imports
 * nothing, so a caller that checks `instanceof TransactionContendedError`
 * (or the API's `code`) can load it without the database driver.
 */

/**
 * Concurrent work on the same documents kept winning, so this one gave up
 * after its retries — nothing it wrote was committed. Safe to try again.
 */
export class TransactionContendedError extends Error {
  readonly code = "TRANSACTION_CONTENDED";

  constructor(label: string, cause?: unknown) {
    super(`${label}: another change to the same records is in progress`);
    this.name = "TransactionContendedError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The commit was sent and its answer was lost. The work may or may not have
 * committed; only reading the records again can tell. Never treated as either.
 */
export class TransactionOutcomeUnknownError extends Error {
  readonly code = "TRANSACTION_OUTCOME_UNKNOWN";

  constructor(label: string, cause?: unknown) {
    super(`${label}: the database did not confirm whether the change was saved`);
    this.name = "TransactionOutcomeUnknownError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}
