import "server-only";

import { and, count, eq, inArray, sql, type SQL } from "drizzle-orm";
import { escapeLike } from "@/lib/access/pg-helpers";
import { invalidValueError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { MAX_TAGS } from "@/lib/parties/contact";
import { getDb } from "@/lib/pg/client";
import { customerGroups, customers } from "@/lib/pg/schema";
import type { CustomerBulkBody } from "@/lib/customers/customer-schemas";

/**
 * One change to many customers from the list's selection (Customers audit,
 * gap B): a group (or none), a tag added or taken off, archived or restored.
 * One UPDATE per call, at most one page of ids.
 *
 * A tag is the same tag whatever its case, as `normalizeTags` reads it: it is
 * added only to customers who lack it and have room (at most `MAX_TAGS`), and
 * taken off in any case it was written in.
 */

export interface CustomerBulkResult {
  /** Customers the selection named that exist. */
  matched: number;
  /** Customers the change actually changed (one already in the group is not). */
  changed: number;
}

/** One of the customer's tags is `tag`, whatever its case (Mongo's `/^tag$/i`). */
function hasTag(tag: string): SQL {
  return sql`exists (select 1 from unnest(${customers.tags}) as t(tag) where t.tag ilike ${escapeLike(tag)})`;
}

export async function bulkUpdateCustomers(input: CustomerBulkBody): Promise<CustomerBulkResult> {
  const ids = input.ids.map((id) => id.toLowerCase());
  const db = getDb();
  const selection = inArray(customers._id, ids);
  const [counted] = await db.select({ n: count() }).from(customers).where(selection);
  const matched = Number(counted?.n ?? 0);
  let filter: SQL = selection;
  let update: Partial<Record<"groupId" | "tags" | "isActive", unknown>>;

  switch (input.action) {
    case "set_group": {
      const groupId = input.groupId ?? null;
      if (groupId) {
        if (!isValidId(groupId)) throw invalidValueError("_id");
        const [group] = await db
          .select({ _id: customerGroups._id })
          .from(customerGroups)
          .where(eq(customerGroups._id, groupId.toLowerCase()))
          .limit(1);
        if (!group) throw new ValidationError({ groupId: ["That group does not exist"] });
      }
      const target = groupId ? groupId.toLowerCase() : null;
      // Only who it changes: the timestamps would count everyone as changed.
      filter = and(selection, sql`${customers.groupId} is distinct from ${target}`)!;
      update = { groupId: target };
      break;
    }
    case "add_tag": {
      const tag = input.tag!.trim();
      filter = and(selection, sql`not ${hasTag(tag)}`, sql`cardinality(${customers.tags}) < ${MAX_TAGS}`)!;
      update = { tags: sql`array_append(${customers.tags}, ${tag}::text)` };
      break;
    }
    case "remove_tag": {
      const tag = input.tag!.trim();
      filter = and(selection, hasTag(tag))!;
      update = {
        tags: sql`array(select t.tag from unnest(${customers.tags}) with ordinality as t(tag, n)
          where not (t.tag ilike ${escapeLike(tag)}) order by t.n)`,
      };
      break;
    }
    case "archive":
      filter = and(selection, eq(customers.isActive, true))!;
      update = { isActive: false };
      break;
    case "restore":
      filter = and(selection, eq(customers.isActive, false))!;
      update = { isActive: true };
      break;
  }

  const changed = await db
    .update(customers)
    .set(update as Partial<typeof customers.$inferInsert>)
    .where(filter)
    .returning({ _id: customers._id });
  return { matched, changed: changed.length };
}
