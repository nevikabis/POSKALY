import { getColumnTable, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/pg/client";
import { nextSequence } from "@/lib/pg/counters";
import { parseNumericOrNull } from "@/lib/pg/numeric";
import type { Tx } from "@/lib/pg/transaction";

/**
 * Document numbers: SAL-000001, PO-000012, BILL-000003.
 *
 * Every numbered document (sale, return, purchase order, goods receipt, bill,
 * payment, journal, transfer, stock count) takes its number from one atomic
 * counter per `<kind>:<prefix>`, so two tills ringing up at the same moment
 * never share a number. The prefix comes from the business's settings (M2's
 * Settings → Numbering writes it); changing a prefix starts a fresh counter
 * for the new one, seeded from the highest number already stored with it, so
 * an import or a restored backup never collides with what follows.
 *
 * Main-app did this three times (online orders, POS orders, returns); this is
 * the one copy.
 *
 * The counter is a row of `counters` (lib/pg/counters.ts). A caller names its
 * numbers' column (`seedFrom: { column: sales.number }`) and may pass its
 * `tx`: a number taken inside the document's own transaction is given back
 * when that transaction rolls back.
 */

export const DOCUMENT_NUMBER_WIDTH = 6;
const MAX_PREFIX_LENGTH = 10;

/** Upper-case letters, digits and dashes; else the fallback. */
export function normalizeNumberPrefix(value: unknown, fallback: string): string {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, MAX_PREFIX_LENGTH);
  return normalized || fallback;
}

export function formatDocumentNumber(
  prefix: string,
  sequence: number,
  width = DOCUMENT_NUMBER_WIDTH,
): string {
  return `${prefix}${String(Math.max(0, Math.trunc(sequence))).padStart(width, "0")}`;
}

/** The numeric tail of a number carrying this prefix, or null. */
export function parseDocumentSequence(number: unknown, prefix: string): number | null {
  if (typeof number !== "string" || !number.startsWith(prefix)) return null;
  const tail = number.slice(prefix.length);
  return /^\d+$/.test(tail) ? Number(tail) : null;
}

export function documentNumberCounterKey(kind: string, prefix: string): string {
  return `${kind}:${prefix}`;
}

/**
 * The highest sequence already stored under a prefix: the highest numeric
 * tail among the values of `column` that are the prefix and digits only,
 * compared NUMERICALLY. A lexicographic sort would rank SAL999999 above
 * SAL1000000, and a counter re-seeded past a million documents would restart
 * at the wrong value and grind through duplicate-key retries. Runs once per
 * counter, when it is first created, outside any transaction.
 */
export async function readMaxColumnSequence(column: AnyPgColumn, prefix: string): Promise<number> {
  const tail = sql`substr(${column}, ${prefix.length + 1})`;
  const [row] = await getDb()
    .select({ max: sql<string | null>`max(${tail}::numeric)` })
    .from(getColumnTable<PgTable>(column))
    .where(sql`starts_with(${column}, ${prefix}) and ${tail} ~ '^[0-9]+$'`);
  return parseNumericOrNull(row?.max) ?? 0;
}

/** Where numbers of a kind are stored, for seeding a new counter from the max: the column that holds them. */
export type NumberSource = { column: AnyPgColumn };

export interface NextDocumentNumberOptions {
  /** What is being numbered: "sale", "purchase-order" … one counter family each. */
  kind: string;
  /** Already normalised (`normalizeNumberPrefix`). */
  prefix: string;
  width?: number;
  /** Where numbers of this kind are stored, for seeding a new counter from the max. */
  seedFrom?: NumberSource;
  /**
   * The caller's transaction: the number is taken in it, and given back if it
   * rolls back (`nextSequence`, lib/pg/counters.ts).
   */
  tx?: Tx | null;
}

/** The next number, atomically; seeds a new counter from what is stored. */
export async function nextDocumentNumber(options: NextDocumentNumberOptions): Promise<string> {
  const key = documentNumberCounterKey(options.kind, options.prefix);
  const seed = options.seedFrom;
  const sequence = await nextSequence(key, {
    tx: options.tx,
    seed: seed ? () => readMaxColumnSequence(seed.column, options.prefix) : undefined,
  });
  return formatDocumentNumber(options.prefix, sequence, options.width);
}

/**
 * BT port wave 6: posmic seeds a new counter before its transaction (`prepareDocumentNumber`). Posify's
 * `nextDocumentNumber` seeds inline, so there is nothing to prepare.
 */
export async function prepareDocumentNumber(_options: Pick<NextDocumentNumberOptions, "kind" | "prefix" | "seedFrom">): Promise<void> {}
