import { eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { counters } from "@/lib/pg/schema/system";
import type { Tx } from "@/lib/pg/transaction";

/**
 * Gapless numbers: SAL-000001, SAL-000002 … with none skipped.
 *
 * `getNextSequence` (models/counter.model.ts) on PostgreSQL. One statement
 * adds 1 to the counter's row and returns the new value, creating the row on
 * first use. Inside the caller's transaction (`tx`) the row stays locked until
 * that transaction ends, so a document that rolls back gives its number back.
 * A PostgreSQL `SEQUENCE` would not: it moves on even when the transaction
 * that took a number rolls back (docs/POSTGRESQL_MIGRATION.md §4.3).
 *
 * The price is the same as on MongoDB: every transaction that numbers the
 * same kind waits for the one before it to finish, and one that read the
 * counter before the other committed runs again (a serialization failure,
 * retried by lib/pg/transaction.ts). So only short transactions take a
 * number inside them. Without `tx` the number is taken at once, and a caller
 * that fails afterwards leaves a gap.
 */

export type NextSequenceOptions = {
  /** The caller's transaction: the number is taken in it, and given back if it rolls back. */
  tx?: Tx | null;
  /**
   * The value to start from when the counter does not exist yet, usually the
   * highest number already stored, so the first number is that plus one
   * (an import or a restored backup never collides with what follows).
   */
  seed?: () => Promise<number> | number;
};

// Counter names whose row this process has seen or created; once there, the
// seed is never asked for again.
const seededCounters = new Set<string>();

/** Add 1 to the counter `name` and return the new value. */
export async function nextSequence(name: string, options: NextSequenceOptions = {}): Promise<number> {
  if (options.seed && !seededCounters.has(name)) {
    await seedCounter(name, options.seed);
    seededCounters.add(name);
  }

  const [row] = await (options.tx ?? getDb())
    .insert(counters)
    .values({ name, seq: 1 })
    .onConflictDoUpdate({ target: counters.name, set: { seq: sql`${counters.seq} + 1` } })
    .returning({ seq: counters.seq });
  return row.seq;
}

/**
 * Create the counter at its seed, committed at once, outside any caller's
 * transaction, as the MongoDB version did. Seeded inside one, a rollback
 * would remove the row while this process remembered it as seeded, and the
 * next number would start again at 1. If another request created the row in
 * the meantime, its seed stands.
 *
 * A caller's transaction that started before the seed was written does not
 * see the new row, so its first increment there is a serialization failure
 * and lib/pg/transaction.ts runs the unit once more: one extra run per counter
 * per process, the first time it is used.
 */
async function seedCounter(name: string, seed: () => Promise<number> | number): Promise<void> {
  const database = getDb();
  const [existing] = await database.select({ name: counters.name }).from(counters).where(eq(counters.name, name)).limit(1);
  if (existing) return;
  // `seq` is a bigint column: a fractional seed is cut to its whole part.
  const start = Math.max(0, Math.trunc(Number(await seed())) || 0);
  await database.insert(counters).values({ name, seq: start }).onConflictDoNothing({ target: counters.name });
}
