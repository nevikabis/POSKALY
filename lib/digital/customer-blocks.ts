import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, digitalCustomerBlocks, users as staff } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { audit } from "../audit";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { isValidId } from "../ids";
import type { DigitalActor } from "./digital-actor";
import { assertReviewOn } from "./review-rules";

/**
 * BT T3 Digital Goods (D-773): customers blocked from buying digital items (a chargeback, a reseller, a stolen card).
 *
 * One live block per customer (`digital_customer_blocks_live_key`); lifting closes the row with who, when and why, never deletes
 * it, so the customer's history stays. A live block refuses a sale with digital lines at the till (`daily-limits.ts`, before
 * anything is written) and holds an offline sale that comes back with one (`blocked`, the review queue). Other goods sell as
 * before. Blocking and lifting need `digital.approve` (the route) and the type-only feature `digital.review`; each is audited on
 * the customer.
 */

export interface CustomerBlock {
  id: string;
  customerId: string;
  customerName: string | null;
  customerPhone: string | null;
  reason: string;
  blockedAt: string;
  blockedBy: string | null;
  blockedByName: string | null;
  liftedAt: string | null;
  liftedBy: string | null;
  liftedByName: string | null;
  liftNote: string | null;
}

const TEXT_MAX = 300;
const LIFTED_SHOWN = 50;

/** The customer's live block, or null. Inside the sale's transaction when given one. */
export async function liveBlockOf(customerId: string, executor: Executor = getDb()): Promise<{ id: string; reason: string } | null> {
  const [row] = await executor.select({ id: digitalCustomerBlocks._id, reason: digitalCustomerBlocks.reason }).from(digitalCustomerBlocks).where(and(eq(digitalCustomerBlocks.customerId, customerId), isNull(digitalCustomerBlocks.liftedAt))).limit(1);
  return row ?? null;
}

async function viewsOf(rows: Array<typeof digitalCustomerBlocks.$inferSelect>, executor: Executor): Promise<CustomerBlock[]> {
  if (rows.length === 0) return [];
  const customerIds = [...new Set(rows.map((row) => row.customerId))];
  const staffIds = [...new Set(rows.flatMap((row) => [row.blockedBy, row.liftedBy]).filter((id): id is string => Boolean(id)))];
  const people = await executor.select({ id: customers._id, name: customers.name, phone: customers.phone }).from(customers).where(inArray(customers._id, customerIds));
  const seats = staffIds.length ? await executor.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, staffIds)) : [];
  const nameOf = (id: string | null) => (id ? seats.find((seat) => seat.id === id)?.name ?? null : null);
  return rows.map((row) => {
    const person = people.find((entry) => entry.id === row.customerId);
    return {
      id: row._id,
      customerId: row.customerId,
      customerName: person?.name ?? null,
      customerPhone: person?.phone ?? null,
      reason: row.reason,
      blockedAt: row.blockedAt.toISOString(),
      blockedBy: row.blockedBy,
      blockedByName: nameOf(row.blockedBy),
      liftedAt: row.liftedAt?.toISOString() ?? null,
      liftedBy: row.liftedBy,
      liftedByName: nameOf(row.liftedBy),
      liftNote: row.liftNote,
    };
  });
}

/** The live blocks (newest first) and the last lifted ones, or one customer's whole history. */
export async function listCustomerBlocks(filter: { customerId?: string } = {}): Promise<{ live: CustomerBlock[]; lifted: CustomerBlock[] }> {
  await assertReviewOn();
  const db = getDb();
  const byCustomer = filter.customerId ? eq(digitalCustomerBlocks.customerId, filter.customerId) : undefined;
  const live = await db.select().from(digitalCustomerBlocks).where(and(isNull(digitalCustomerBlocks.liftedAt), byCustomer)).orderBy(desc(digitalCustomerBlocks.blockedAt), asc(digitalCustomerBlocks._id));
  const lifted = await db.select().from(digitalCustomerBlocks).where(and(isNotNull(digitalCustomerBlocks.liftedAt), byCustomer)).orderBy(desc(digitalCustomerBlocks.liftedAt)).limit(LIFTED_SHOWN);
  return { live: await viewsOf(live, db), lifted: await viewsOf(lifted, db) };
}

/** Blocks a customer from digital items. 409 `already_blocked` while a block is live. */
export async function blockCustomer(input: { customerId: string; reason: string }, actor: DigitalActor, now: Date = new Date()): Promise<CustomerBlock> {
  await assertReviewOn();
  const reason = input.reason.trim().slice(0, TEXT_MAX);
  if (!reason) throw new ValidationError({ reason: ["Say why the customer is blocked"] });
  if (!isValidId(input.customerId)) throw new ValidationError({ customerId: ["Choose a customer"] });
  return withTransaction("digital.blocks.add", async (tx) => {
    const [customer] = await tx.select({ id: customers._id, name: customers.name }).from(customers).where(eq(customers._id, input.customerId)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    if (await liveBlockOf(customer.id, tx)) throw new ConflictError(`${customer.name ?? "This customer"} is already blocked from digital items`, { digitalRefusal: "already_blocked" });
    const [row] = await tx.insert(digitalCustomerBlocks).values({ customerId: customer.id, reason, blockedBy: actor.userId, blockedAt: now }).returning();
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: customer.id, resourceName: customer.name ?? "Customer", changes: { summary: `Blocked from buying digital items: ${reason}`, after: { digitalBlock: reason } } }, { tx });
    return (await viewsOf([row!], tx))[0]!;
  });
}

/** Lifts a live block (the row is closed, not deleted). 409 `not_blocked` when it was already lifted. */
export async function liftCustomerBlock(blockId: string, input: { note?: string | null }, actor: DigitalActor, now: Date = new Date()): Promise<CustomerBlock> {
  await assertReviewOn();
  const note = input.note?.trim().slice(0, TEXT_MAX) || null;
  return withTransaction("digital.blocks.lift", async (tx) => {
    const [row] = await tx.select().from(digitalCustomerBlocks).where(eq(digitalCustomerBlocks._id, blockId)).limit(1).for("update");
    if (!row) throw new NotFoundError("Block");
    if (row.liftedAt) throw new ConflictError("This block was already lifted", { digitalRefusal: "not_blocked" });
    const [lifted] = await tx.update(digitalCustomerBlocks).set({ liftedAt: now, liftedBy: actor.userId, liftNote: note, updatedAt: now }).where(eq(digitalCustomerBlocks._id, row._id)).returning();
    const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers._id, row.customerId)).limit(1);
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: row.customerId, resourceName: customer?.name ?? "Customer", changes: { summary: `Allowed to buy digital items again${note ? `: ${note}` : ""}`, before: { digitalBlock: row.reason }, after: { digitalBlock: null } } }, { tx });
    return (await viewsOf([lifted!], tx))[0]!;
  });
}
