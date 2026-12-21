import "server-only";

import { asc, desc } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { getDb } from "@/lib/pg/client";
import { locations } from "@/lib/pg/schema";
import { byBytes } from "@/lib/access/pg-helpers";
import { inBranches } from "@/lib/accounting/books-db";

/** The branches a viewer may filter and post by, by name (archived ones too: their journals stay). */
export async function visibleBranches(scope: LocationScope): Promise<Array<{ _id: string; name: string }>> {
  const rows = await getDb()
    .select({ _id: locations._id, name: locations.name })
    .from(locations)
    .where(inBranches(scope, locations._id))
    .orderBy(desc(locations.isActive), asc(byBytes(locations.name)));
  return rows.map((row) => ({ _id: row._id, name: row.name }));
}
