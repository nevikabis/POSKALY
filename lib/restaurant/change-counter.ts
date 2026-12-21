import "server-only";

import { eq } from "drizzle-orm";
import { assertLocationAccess, type LocationScope } from "@/lib/access/scope";
import { db } from "@/lib/pg/client";
import { rstChangeCounters } from "@/lib/pg/schema";

/**
 * The read half of the branch's restaurant change counter (docs/port-v1.1/PLAN.md D6): `notify.ts` moves it by one in
 * every change's transaction; the tables view and the kitchen display poll this and reload when it moved. A branch
 * with no change yet has no row and reads 0. A branch outside the person's scope is a 403.
 */
export interface BranchChanges {
  locationId: string;
  seq: number;
  /** When it last moved; null before the branch's first change. */
  updatedAt: Date | null;
}

export async function readBranchChanges(scope: LocationScope, locationId: string): Promise<BranchChanges> {
  assertLocationAccess(scope, locationId);
  const [row] = await db
    .select({ seq: rstChangeCounters.seq, updatedAt: rstChangeCounters.updatedAt })
    .from(rstChangeCounters)
    .where(eq(rstChangeCounters.locationId, locationId))
    .limit(1);
  return { locationId, seq: row?.seq ?? 0, updatedAt: row?.updatedAt ?? null };
}
