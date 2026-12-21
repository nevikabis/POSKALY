import "server-only";

import { asc, sql } from "drizzle-orm";
import { searchCustomers } from "@/lib/customers/customer-search";
import { partySearchCondition } from "@/lib/parties/party-store";
import { db } from "@/lib/pg/client";
import { suppliers } from "@/lib/pg/schema";

export interface StatementParty {
  id: string;
  name: string;
  phone: string | null;
}

/**
 * The statement reports' picker (R12): customers or suppliers by a name,
 * phone or email prefix, eight at most, archived ones included (a statement
 * is history). Only an id, a name and a phone. Suppliers come by name in
 * byte order (`collate "C"`), as MongoDB sorted them, the older one first
 * on a tie.
 */
export async function statementParties(kind: "customer" | "supplier", q: string): Promise<StatementParty[]> {
  if (kind === "customer") {
    const customers = await searchCustomers(q, { limit: 8, includeArchived: true });
    return customers.map((row) => ({ id: row.id, name: row.name, phone: row.phone || null }));
  }
  const condition = partySearchCondition("supplier", q);
  const rows = condition
    ? await db
        .select({ _id: suppliers._id, name: suppliers.name, phone: suppliers.phone })
        .from(suppliers)
        .where(condition)
        .orderBy(sql`${suppliers.name} collate "C"`, asc(suppliers._id))
        .limit(8)
    : [];
  return rows.map((row) => ({ id: row._id, name: row.name, phone: row.phone ?? null }));
}
