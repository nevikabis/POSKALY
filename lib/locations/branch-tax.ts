import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, eq, sql } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { getDb } from "@/lib/pg/client";
import { taxGroups } from "@/lib/pg/schema";

/**
 * The tax groups Settings → Branches offers as a branch's default (M1's
 * tax groups). The tax engine reads the branch's choice back through M1's
 * `branchDefaultTaxGroupId` (lib/tax/tax-data.ts); this side only lists and
 * checks what may be chosen.
 */

/** Active groups by name: what the branch form offers. */
export async function listTaxGroupOptions(): Promise<Array<{ id: string; name: string }>> {
  const rows = await getDb()
    .select({ id: taxGroups._id, name: taxGroups.name })
    .from(taxGroups)
    .where(eq(taxGroups.isActive, true))
    .orderBy(asc(sql`${taxGroups.name} collate "C"`));
  return rows;
}

export async function assertTaxGroupExists(id: string): Promise<void> {
  const [group] = isValidId(id)
    ? await getDb()
        .select({ id: taxGroups._id })
        .from(taxGroups)
        .where(and(eq(taxGroups._id, id), eq(taxGroups.isActive, true)))
        .limit(1)
    : [];
  if (!group) throw new ValidationError("That tax group does not exist");
}
