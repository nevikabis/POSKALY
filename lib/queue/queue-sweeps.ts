import { ne } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { queueServices } from "@/lib/pg/schema";
import { closeStaleTickets, expireCalledTickets } from "./queue-tickets";

/**
 * CG3 (W4-J, W4-T8 join line 8): the two sweeps behind the queue, as tenant cron jobs (config/cron.config.ts `queue-sweep` every
 * minute, `queue-close-stale` nightly). Each visits the branches that have a queue (a branch with a service that is not archived):
 *
 * - `runQueueSweep`: a called ticket nobody came for, past the branch's minutes, becomes a no-show (`expireCalledTickets`);
 * - `runQueueNightly`: tickets of an earlier queue day still waiting or called are closed as left (`closeStaleTickets`).
 *
 * Without them staff press No-show by hand and stale tickets simply never get called (calls look at today's queue day only).
 */

async function branchesWithAQueue(): Promise<string[]> {
  const rows = await getDb().selectDistinct({ locationId: queueServices.locationId }).from(queueServices).where(ne(queueServices.status, "archived"));
  return rows.map((row) => row.locationId);
}

export async function runQueueSweep(now: Date = new Date()): Promise<{ branches: number; noShows: number }> {
  const branches = await branchesWithAQueue();
  let noShows = 0;
  for (const locationId of branches) noShows += await expireCalledTickets(locationId, now);
  return { branches: branches.length, noShows };
}

export async function runQueueNightly(now: Date = new Date()): Promise<{ branches: number; closed: number }> {
  const branches = await branchesWithAQueue();
  let closed = 0;
  for (const locationId of branches) closed += await closeStaleTickets(locationId, now);
  return { branches: branches.length, closed };
}
