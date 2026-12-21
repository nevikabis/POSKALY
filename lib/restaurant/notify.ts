import "server-only";

import { sql } from "drizzle-orm";
import { locations, rstChangeCounters } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * Tells a branch's screens that something they show changed (docs/port-v1.1/PLAN.md D6): the branch's restaurant
 * change counter (`rst_change_counters`) moves by one in the change's own transaction, so it moves exactly when the
 * change commits. The tables view and the kitchen display poll it and reload when it moved. Posmic pushes events
 * instead (`emitEvent` on the branch's `orders:` and `kds:` channels); this is the one seam where server push can come
 * later.
 *
 * Who moves it: every tab write (tab-store.ts `emitTabUpdated`), and every kitchen change: a ticket made, voided, moved,
 * an item ticked, a ticket rushed, re-fired or printed (kitchen.ts, kitchen-refire.ts, kitchen-printing.ts), and an item
 * marked sold out or put on sale again (sold-out.ts). A save of Settings → Restaurant moves every branch's counter
 * (`bumpAllBranchChanges`, from settings-save.ts), so a running screen reads "Late after", the accept step and the
 * courses again on its next poll. A change that writes nothing moves nothing.
 *
 * Call it late in the transaction: the counter's row is the branch's, and it stays locked until the commit (a second
 * call in the same transaction only adds one more). Two writers at one branch meet on this row: under REPEATABLE READ
 * the second waits, fails with 40001 and runs again (`withTransaction`).
 */
export async function bumpBranchChanges(tx: Tx, locationId: string, now: Date): Promise<void> {
  await tx
    .insert(rstChangeCounters)
    .values({ locationId, seq: 1, updatedAt: now })
    .onConflictDoUpdate({ target: rstChangeCounters.locationId, set: { seq: sql`${rstChangeCounters.seq} + 1`, updatedAt: now } });
}

/**
 * Moves every branch's counter by one, in the transaction of a change that is the business's, not one branch's (a save of
 * Settings → Restaurant): each screen then reads the board and the kitchen's set-up again on its next poll. A branch with
 * no counter yet gets one.
 */
export async function bumpAllBranchChanges(tx: Tx, now: Date): Promise<void> {
  await tx.execute(
    sql`insert into rst_change_counters (location_id, seq, updated_at) select ${locations._id}, 1, ${now} from locations on conflict (location_id) do update set seq = rst_change_counters.seq + 1, updated_at = excluded.updated_at`,
  );
}
