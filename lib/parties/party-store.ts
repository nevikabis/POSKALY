import "server-only";

import { and, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { escapeLike } from "@/lib/access/pg-helpers";
import { getDb } from "@/lib/pg/client";
import { customers, customerSearchKeys, suppliers, supplierSearchKeys } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { foldName, phoneSearchDigits } from "@/lib/parties/search-keys";

/**
 * What the customer, supplier and store credit services share on
 * PostgreSQL, where MongoDB did these things for them: the handle a write
 * runs on, the search key rows that stand in for Mongo's `nameKeys` and
 * `phoneKeys` arrays (lib/pg/schema/parties.ts), and the counter search over
 * them.
 */

/** How a parties service joins its caller's unit of work: `tx`, the caller's transaction (lib/pg/transaction.ts). */
export interface InTx {
  tx?: Tx | null;
}

/** The caller's transaction when there is one, else the pool. */
export function executorOf(options?: InTx | null): Executor {
  return options?.tx ?? getDb();
}

/** `work` in the caller's transaction when it passed one, else in one of its own. */
export function inPartyTransaction<T>(label: string, options: InTx | null | undefined, work: (tx: Tx) => Promise<T>): Promise<T> {
  return options?.tx ? work(options.tx) : withTransaction(label, work);
}

// ---------------------------------------------------------------------------
// Search keys
// ---------------------------------------------------------------------------

export type PartyKind = "customer" | "supplier";

/** A party's keys to write, by list; a list left out keeps its rows. */
export interface SearchKeysUpdate {
  name?: readonly string[];
  phone?: readonly string[];
}

/**
 * Rewrites a party's search keys of the lists given, in `executor` (the
 * record's own transaction): what Mongo's `pre("validate")` hook and the
 * services' `nameKeys`/`phoneKeys` writes did to the arrays. An empty list
 * clears it.
 */
export async function writeSearchKeys(executor: Executor, party: PartyKind, partyId: string, update: SearchKeysUpdate): Promise<void> {
  const kinds = (["name", "phone"] as const).filter((kind) => update[kind] !== undefined);
  if (kinds.length === 0) return;
  const rows = kinds.flatMap((kind) => [...new Set(update[kind]!)].filter(Boolean).map((key) => ({ kind, key })));
  if (party === "customer") {
    await executor
      .delete(customerSearchKeys)
      .where(and(eq(customerSearchKeys.customerId, partyId), inArray(customerSearchKeys.kind, kinds)));
    if (rows.length > 0) {
      await executor
        .insert(customerSearchKeys)
        .values(rows.map((row) => ({ customerId: partyId, ...row })))
        .onConflictDoNothing();
    }
    return;
  }
  await executor
    .delete(supplierSearchKeys)
    .where(and(eq(supplierSearchKeys.supplierId, partyId), inArray(supplierSearchKeys.kind, kinds)));
  if (rows.length > 0) {
    await executor
      .insert(supplierSearchKeys)
      .values(rows.map((row) => ({ supplierId: partyId, ...row })))
      .onConflictDoNothing();
  }
}

/** A party's stored keys of one list (tests and the merge's checks). */
export async function readSearchKeys(executor: Executor, party: PartyKind, partyId: string, kind: "name" | "phone"): Promise<string[]> {
  if (party === "customer") {
    const rows = await executor
      .select({ key: customerSearchKeys.key })
      .from(customerSearchKeys)
      .where(and(eq(customerSearchKeys.customerId, partyId), eq(customerSearchKeys.kind, kind)));
    return rows.map((row) => row.key);
  }
  const rows = await executor
    .select({ key: supplierSearchKeys.key })
    .from(supplierSearchKeys)
    .where(and(eq(supplierSearchKeys.supplierId, partyId), eq(supplierSearchKeys.kind, kind)));
  return rows.map((row) => row.key);
}

/** `column LIKE '<text>%'`, case and all, the text taken literally. */
export function startsWith(column: Parameters<typeof like>[0], text: string): SQL {
  return like(column, `${escapeLike(text)}%`);
}

/**
 * The condition for one typed term: a name-word prefix, a phone prefix when
 * the term holds three digits or more, and an email prefix when it looks like
 * the start of one. Every branch is an index range: the keys' `(kind, key
 * text_pattern_ops)` index and the email's. Null when the term searches
 * nothing.
 */
export function partySearchCondition(party: PartyKind, rawTerm: string): SQL | null {
  const term = rawTerm.trim();
  if (!term) return null;
  const keys = party === "customer" ? customerSearchKeys : supplierSearchKeys;
  const keyBranches: SQL[] = [];
  const folded = foldName(term);
  if (folded) keyBranches.push(and(eq(keys.kind, "name"), startsWith(keys.key, folded))!);
  const digits = phoneSearchDigits(term);
  if (digits && /^[\d\s()+.-]+$/.test(term)) keyBranches.push(and(eq(keys.kind, "phone"), startsWith(keys.key, digits))!);

  const branches: SQL[] = [];
  if (keyBranches.length > 0) {
    const condition = keyBranches.length === 1 ? keyBranches[0]! : or(...keyBranches)!;
    branches.push(
      party === "customer"
        ? sql`${customers._id} in (select ${customerSearchKeys.customerId} from ${customerSearchKeys} where ${condition})`
        : sql`${suppliers._id} in (select ${supplierSearchKeys.supplierId} from ${supplierSearchKeys} where ${condition})`,
    );
  }
  if (!/\s/.test(term) && /[a-z0-9]/i.test(term) && term.length >= 3) {
    branches.push(startsWith(party === "customer" ? customers.email : suppliers.email, term.toLowerCase()));
  }
  if (branches.length === 0) return null;
  return branches.length === 1 ? branches[0]! : or(...branches)!;
}
