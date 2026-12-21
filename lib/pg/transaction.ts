import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/pg/client";
import { TransactionContendedError, TransactionOutcomeUnknownError } from "@/lib/pg/transaction-errors";

/**
 * Units of work on PostgreSQL: `withTransaction(label, work)` and
 * `inStockTransaction(label, work)`, the names and shapes the services were
 * written against; a service passes the `tx` below to what it calls.
 *
 * Every unit runs at REPEATABLE READ (a unit that counts rows behind a lock may ask
 * for READ COMMITTED, see `TransactionOptions.isolationLevel`), PostgreSQL's snapshot isolation and the
 * same promise the MongoDB snapshot transactions made: the work reads one
 * consistent picture, and when two units change the same row the later one
 * fails with a serialization failure (`40001`) instead of overwriting.
 * That, and a deadlock (`40P01`), runs the whole callback again on a fresh
 * snapshot, a few times, then answers {@link TransactionContendedError}.
 *
 * PostgreSQL waits for a row another unit holds, where MongoDB answered at
 * once. So every unit sets `lock_timeout`: a till waits a few seconds at most,
 * then gets the same TransactionContendedError (`55P03`), not retried,
 * because the wait already happened.
 *
 * The callback can run more than once, so it must not send email, call a
 * gateway, or do anything else that cannot be rolled back. Those belong after
 * the commit.
 */

/** A unit of work's handle: what the callback gets, and what a service takes where it took a `session`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Either handle: a service that runs inside its caller's unit when given one (`tx ?? db`). */
export type Executor = Db | Tx;

export { TransactionContendedError, TransactionOutcomeUnknownError };

/**
 * Thrown inside a unit of work to have the whole unit run again, like a
 * serialization failure: for a race the work lost and noticed itself (two
 * requests creating the same row, one of them getting a unique violation).
 */
export class TransactionRetryError extends Error {
  constructor(message = "The unit of work lost a race and is trying again", cause?: unknown) {
    super(message);
    this.name = "TransactionRetryError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** How long one statement may wait for a row lock before the unit gives up. */
export const DEFAULT_LOCK_TIMEOUT_MS = 3000;

export type TransactionOptions = {
  /**
   * Runs of the callback before a persistent conflict is reported as
   * {@link TransactionContendedError}. Kept small on purpose: a request should
   * answer "in progress, try again" rather than queue behind another request.
   */
  maxAttempts?: number;
  /** Base pause between runs; grows with each one. */
  backoffMs?: number;
  /** `lock_timeout` for this unit, in milliseconds. */
  lockTimeoutMs?: number;
  /**
   * `"repeatable read"` (the default) reads one snapshot taken before the unit's first statement, so a row lock
   * taken inside it does not show what the unit that held the lock committed. A unit that takes a lock to
   * count rows safely, such as a cap per branch, must read after the lock: `"read committed"` sees each
   * statement's own picture, and the lock does the serialising.
   */
  isolationLevel?: "repeatable read" | "read committed";
};

const SERIALIZATION_FAILURE = "40001";
const DEADLOCK_DETECTED = "40P01";
const LOCK_NOT_AVAILABLE = "55P03";

/**
 * The SQLSTATE of a database error, looked for through `cause`: Drizzle
 * wraps the driver's error in a `DrizzleQueryError`.
 */
export function sqlState(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function isRetryable(error: unknown): boolean {
  if (error instanceof TransactionRetryError) return true;
  const code = sqlState(error);
  return code === SERIALIZATION_FAILURE || code === DEADLOCK_DETECTED;
}

/**
 * Whether an error at COMMIT leaves its outcome open. A refusal from the
 * server (a SQLSTATE) means it rolled back; a lost connection (no SQLSTATE,
 * class 08) or a server going away (57P0x) means nobody can tell.
 */
function isOutcomeUnknown(error: unknown): boolean {
  const code = sqlState(error);
  return code === undefined || code.startsWith("08") || code.startsWith("57P0");
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run `work` as one transaction and return what it returned.
 *
 * Throws {@link TransactionContendedError} when it kept losing to concurrent
 * writers or waited too long for a lock, and
 * {@link TransactionOutcomeUnknownError} when the commit's answer was lost.
 * Any other error is the callback's own, after the transaction rolled back.
 */
export async function runTransaction<T>(
  label: string,
  work: (tx: Tx) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 4);
  const backoffMs = Math.max(0, options.backoffMs ?? 40);
  const lockTimeout = `${Math.max(1, Math.trunc(options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS))}ms`;
  const database = getDb();

  for (let attempt = 1; ; attempt += 1) {
    // Set once the callback has returned: an error after that came from COMMIT.
    let committing = false;
    try {
      return await database.transaction(
        async (tx) => {
          await tx.execute(sql`select set_config('lock_timeout', ${lockTimeout}, true)`);
          const result = await work(tx);
          committing = true;
          return result;
        },
        { isolationLevel: options.isolationLevel ?? "repeatable read" },
      );
    } catch (error) {
      if (committing && isOutcomeUnknown(error)) {
        throw new TransactionOutcomeUnknownError(label, error);
      }
      if (sqlState(error) === LOCK_NOT_AVAILABLE) {
        throw new TransactionContendedError(label, error);
      }
      if (isRetryable(error)) {
        if (attempt < maxAttempts) {
          await delay(backoffMs * attempt);
          continue;
        }
        throw new TransactionContendedError(label, error);
      }
      throw error;
    }
  }
}

/**
 * `runTransaction` under the name the rest of the app reaches for. The label
 * names the unit of work in errors and logs ("sale.complete").
 */
export const withTransaction = runTransaction;

/**
 * The stock ledger's contention handling, as `inStockTransaction` in
 * lib/inventory/stock-ledger.ts has it: a few quick runs, then more rounds
 * with a random pause, so several registers selling the same item sort
 * themselves out instead of answering "busy". A unit that holds the ledger's
 * rows (a sale, a goods receipt, an adjustment: the document and its stock
 * commit together) runs in this instead of `withTransaction`.
 *
 * A lock wait that ran out (`55P03`) is not given more rounds: the unit has
 * already waited `lock_timeout`.
 */
const LEDGER_TRANSACTION = { maxAttempts: 3, backoffMs: 5 } as const;
const CONTENTION_ROUNDS = 10;
const CONTENTION_PAUSE_MS = 12;

export async function inStockTransaction<T>(label: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let round = 1; ; round += 1) {
    try {
      return await withTransaction(label, work, LEDGER_TRANSACTION);
    } catch (error) {
      const contended = error instanceof TransactionContendedError;
      if (!contended || sqlState(error) === LOCK_NOT_AVAILABLE || round >= CONTENTION_ROUNDS) throw error;
      await delay(Math.random() * CONTENTION_PAUSE_MS * round);
    }
  }
}
