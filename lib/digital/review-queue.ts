import { and, asc, desc, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codes, customers, digitalItems, fulfilments, sales, type DeliveryKind, type FulfilmentStatus, type HoldReason } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { DIGITAL_FULFIL, enqueueInTx } from "@/lib/port-shims/jobs";
import { ConflictError, ValidationError } from "../api/errors";
import { assertDigitalOn, auditDigital, type DigitalActor } from "./digital-actor";
import { DEFAULT_CHANNELS } from "./digital-items";
import { linkExpiresAt, maskDestination, receiptLineFor, rejectedReceiptLine, usableChannels } from "./digital-rules";
import { markCodeSold, openCode, releaseHeldCode } from "./code-pools";
import { downloadUrlOf } from "./fulfilment";

/**
 * BT T2 Digital Goods (D-772): the review queue. A sale the shop's rule held (`review-rules.ts`, `makeFulfilments`) waits here
 * as one order: every held unit of the sale is approved or rejected together, by someone with `digital.approve`, with a note
 * (a rejection needs one). Each decision is one locked transaction and one audit entry.
 *
 * - **Approve**: a held code becomes `sold`, a file's link and a credit's expiry start from now (the wait does not eat them), the
 *   receipt line becomes what it would have been, and the unit goes `pending` with its `digital.fulfil` job queued in the same
 *   transaction: the worker then delivers it on its channels exactly as an unheld sale (once: the job's singleton key, and a
 *   second approval finds nothing held).
 * - **Reject**: the unit is `rejected`, its code goes back to the pool (nobody ever saw it: it was never printed or sent),
 *   nothing is delivered and the receipt says a refund is due; the money goes back through a return as usual (which revokes
 *   nothing more).
 *
 * The queue is read and decided under `digital.goods` (not the type-only `digital.review`), so what was held before a shop's
 * type changed can still be released or refused.
 */

export interface HeldOrder {
  saleId: string;
  saleNumber: string;
  soldAt: string;
  saleTotal: number;
  customerId: string | null;
  customerName: string | null;
  reasons: HoldReason[];
  items: Array<{ fulfilmentId: string; productName: string; delivery: DeliveryKind; unitNo: number }>;
}

export interface DecidedOrder {
  saleId: string;
  saleNumber: string;
  decision: "approved" | "rejected";
  reviewedAt: string;
  reviewedBy: string | null;
  note: string | null;
  units: number;
}

const NOTE_MAX = 300;

async function ordersOf(rows: Array<typeof fulfilments.$inferSelect>): Promise<HeldOrder[]> {
  if (rows.length === 0) return [];
  const db = getDb();
  const saleIds = [...new Set(rows.map((row) => row.saleId))];
  const saleRows = await db.select({ id: sales._id, total: sales.total, soldAt: sales.soldAt }).from(sales).where(inArray(sales._id, saleIds));
  const customerIds = [...new Set(rows.map((row) => row.customerId).filter((id): id is string => Boolean(id)))];
  const customerRows = customerIds.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)) : [];
  const orders = new Map<string, HeldOrder>();
  for (const row of rows) {
    const sale = saleRows.find((entry) => entry.id === row.saleId);
    const order = orders.get(row.saleId) ?? {
      saleId: row.saleId,
      saleNumber: row.saleNumber,
      soldAt: (sale?.soldAt ?? row.createdAt).toISOString(),
      saleTotal: Number(sale?.total ?? 0),
      customerId: row.customerId,
      customerName: customerRows.find((entry) => entry.id === row.customerId)?.name ?? null,
      reasons: [],
      items: [],
    };
    for (const reason of row.holdReasons ?? []) if (!order.reasons.includes(reason)) order.reasons.push(reason);
    order.items.push({ fulfilmentId: row._id, productName: row.productName, delivery: row.delivery, unitNo: row.unitNo });
    orders.set(row.saleId, order);
  }
  return [...orders.values()];
}

/** The orders waiting for review, oldest first, and the last decisions (30 days, newest first). */
export async function listReviewQueue(now: Date = new Date()): Promise<{ held: HeldOrder[]; decided: DecidedOrder[] }> {
  const db = getDb();
  const heldRows = await db.select().from(fulfilments).where(and(eq(fulfilments.status, "held"), isNull(fulfilments.revokedAt))).orderBy(asc(fulfilments.createdAt), asc(fulfilments.saleLineId), asc(fulfilments.unitNo)).limit(500);
  const decidedRows = await db
    .select({ saleId: fulfilments.saleId, saleNumber: fulfilments.saleNumber, status: fulfilments.status, reviewedAt: fulfilments.reviewedAt, reviewedBy: fulfilments.reviewedBy, note: fulfilments.reviewNote })
    .from(fulfilments)
    .where(and(isNotNull(fulfilments.reviewedAt), gte(fulfilments.reviewedAt, new Date(now.getTime() - 30 * 86_400_000))))
    .orderBy(desc(fulfilments.reviewedAt))
    .limit(500);
  const decided = new Map<string, DecidedOrder>();
  for (const row of decidedRows) {
    const known = decided.get(row.saleId);
    if (known) {
      known.units += 1;
      continue;
    }
    if (decided.size >= 50) continue;
    decided.set(row.saleId, { saleId: row.saleId, saleNumber: row.saleNumber, decision: row.status === "rejected" ? "rejected" : "approved", reviewedAt: row.reviewedAt!.toISOString(), reviewedBy: row.reviewedBy, note: row.note, units: 1 });
  }
  return { held: await ordersOf(heldRows), decided: [...decided.values()] };
}

function cleanNote(note: string | null | undefined): string | null {
  const text = (note ?? "").trim();
  return text ? text.slice(0, NOTE_MAX) : null;
}

async function lockHeld(tx: Parameters<Parameters<typeof withTransaction>[1]>[0], saleId: string) {
  const rows = await tx.select().from(fulfilments).where(and(eq(fulfilments.saleId, saleId), eq(fulfilments.status, "held"), isNull(fulfilments.revokedAt))).orderBy(asc(fulfilments.saleLineId), asc(fulfilments.unitNo)).for("update");
  if (rows.length === 0) throw new ConflictError("Nothing of this sale waits for review", { digitalRefusal: "not_held" });
  return rows;
}

/** Approves every held unit of a sale: each is delivered by the worker as an unheld sale would be. Needs `digital.approve`. */
export async function approveHeldOrder(saleId: string, input: { note?: string | null }, actor: DigitalActor, now: Date = new Date()): Promise<{ approved: number; status: FulfilmentStatus }> {
  await assertDigitalOn();
  const note = cleanNote(input.note);
  return withTransaction("digital.review.approve", async (tx) => {
    const rows = await lockHeld(tx, saleId);
    const items = await tx.select().from(digitalItems).where(inArray(digitalItems._id, [...new Set(rows.map((row) => row.itemId))]));
    const customerId = rows[0]!.customerId;
    const [customer] = customerId ? await tx.select({ phone: customers.phone, email: customers.email }).from(customers).where(eq(customers._id, customerId)).limit(1) : [];
    for (const f of rows) {
      const item = items.find((entry) => entry._id === f.itemId);
      let code: string | null = null;
      if (f.delivery === "code") {
        const [held] = await tx.select().from(codes).where(eq(codes.fulfilmentId, f._id)).limit(1);
        if (held) {
          await markCodeSold(tx, held._id, now);
          code = openCode(held);
        }
      }
      const channels = item ? usableChannels(item.channels ?? DEFAULT_CHANNELS, customer ? { phone: customer.phone ?? null, email: customer.email ?? null, hasPortal: true } : null) : [];
      const until = f.downloadToken && item ? linkExpiresAt(now, item.linkHours) : null;
      const creditExpiresOn = f.delivery === "credit" && item?.creditExpiresDays ? new Date(now.getTime() + item.creditExpiresDays * 86_400_000).toISOString().slice(0, 10) : f.creditExpiresOn;
      const receiptLine = item
        ? receiptLineFor({
            delivery: f.delivery,
            product: f.productName,
            code,
            printOnReceipt: item.printOnReceipt,
            sentTo: channels.includes("sms") ? maskDestination(customer?.phone) : null,
            link: f.delivery === "file" && f.downloadToken ? await downloadUrlOf(f.downloadToken) : null,
            until: until ? until.toISOString().slice(0, 10) : null,
            amount: f.delivery === "credit" && f.creditAmount ? `${f.creditAmount} ${f.creditUnit ?? ""}`.trim() : null,
          })
        : f.receiptLine;
      await tx
        .update(fulfilments)
        .set({ status: "pending", nextTryAt: now, tries: 0, linkExpiresAt: until ?? f.linkExpiresAt, creditExpiresOn, receiptLine, reviewedBy: actor.userId, reviewedAt: now, reviewNote: note, updatedAt: now })
        .where(eq(fulfilments._id, f._id));
      await enqueueInTx(tx, DIGITAL_FULFIL, { v: 1, fulfilmentId: f._id }, { singletonKey: `digital-fulfil:${f._id}:approved` });
    }
    await auditDigital(actor, "UPDATE", "fulfilment", saleId, rows[0]!.saleNumber, `Approved ${rows.length} held digital item(s) of ${rows[0]!.saleNumber}${note ? `: ${note}` : ""}`, { tx, after: { decision: "approved", units: rows.length, reasons: [...new Set(rows.flatMap((row) => row.holdReasons ?? []))] } });
    return { approved: rows.length, status: "pending" as const };
  });
}

/** Rejects every held unit of a sale: nothing is delivered, the codes go back to the pool. Needs `digital.approve` and a note. */
export async function rejectHeldOrder(saleId: string, input: { note: string }, actor: DigitalActor, now: Date = new Date()): Promise<{ rejected: number; status: FulfilmentStatus }> {
  await assertDigitalOn();
  const note = cleanNote(input.note);
  if (!note) throw new ValidationError({ note: ["Say why the order is rejected"] });
  return withTransaction("digital.review.reject", async (tx) => {
    const rows = await lockHeld(tx, saleId);
    for (const f of rows) {
      if (f.delivery === "code") {
        const [held] = await tx.select({ id: codes._id }).from(codes).where(eq(codes.fulfilmentId, f._id)).limit(1);
        if (held) await releaseHeldCode(tx, held.id);
      }
      await tx.update(fulfilments).set({ status: "rejected", nextTryAt: null, receiptLine: rejectedReceiptLine(f.productName), reviewedBy: actor.userId, reviewedAt: now, reviewNote: note, updatedAt: now }).where(eq(fulfilments._id, f._id));
    }
    await auditDigital(actor, "UPDATE", "fulfilment", saleId, rows[0]!.saleNumber, `Rejected ${rows.length} held digital item(s) of ${rows[0]!.saleNumber}: ${note}`, { tx, after: { decision: "rejected", units: rows.length } });
    return { rejected: rows.length, status: "rejected" as const };
  });
}
